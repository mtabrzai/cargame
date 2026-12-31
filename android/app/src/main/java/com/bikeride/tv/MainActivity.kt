package com.bikeride.tv

import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.ApplicationInfo
import android.graphics.Color
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Bundle
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.Settings
import android.view.KeyEvent
import android.view.Surface
import android.view.View
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import kotlin.concurrent.thread

/**
 * Both apps. On the TV: runs the game server (MiniServer) and shows the game page.
 * On the phone: finds the TV by itself, shows the handlebar page from the TV and feeds it the tilt.
 */
class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var connectScreen: View
    private lateinit var spinner: View
    private lateinit var status: TextView
    private lateinit var hint: TextView
    private lateinit var choices: LinearLayout
    private lateinit var manual: View
    private lateinit var addressInput: EditText
    private lateinit var retryBtn: Button

    private val prefs by lazy { getSharedPreferences("bikeride", MODE_PRIVATE) }
    private val tvMode by lazy { resources.getBoolean(R.bool.tv_mode) }
    private val wifi by lazy { applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager }
    private val connectivity by lazy { getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager }
    private val sensors by lazy { getSystemService(Context.SENSOR_SERVICE) as? SensorManager }

    private var server: MiniServer? = null
    private var wifiLock: WifiManager.WifiLock? = null
    private var multicastLock: WifiManager.MulticastLock? = null
    private var pageFailed = false
    private var choosing = false
    @Volatile private var onWifi = false
    @Volatile private var search = 0 // every new search gets a number; older ones see it changed and stop

    // ---------- tilt ----------

    private var rotation = 0
    private var rotationAt = 0L
    private var tiltAt = 0L

    // Sends the direction of gravity plus the display rotation to the page, which turns it into
    // steering (public/tilt.js: one tested implementation for the app and for browsers).
    private val tiltListener = object : SensorEventListener {
        override fun onSensorChanged(e: SensorEvent) {
            if (e.timestamp - tiltAt < 7_000_000L || connectScreen.visibility == View.VISIBLE) return
            tiltAt = e.timestamp
            if (e.timestamp - rotationAt > 200_000_000L) { // the phone may be turned the other way round
                rotationAt = e.timestamp
                @Suppress("DEPRECATION")
                rotation = when (windowManager.defaultDisplay.rotation) {
                    Surface.ROTATION_90 -> 90
                    Surface.ROTATION_180 -> 180
                    Surface.ROTATION_270 -> 270
                    else -> 0
                }
            }
            val v = e.values
            webView.evaluateJavascript("window.__brGravity&&__brGravity(${v[0]},${v[1]},${v[2]},$rotation,${e.timestamp / 1_000_000L})", null)
        }

        override fun onAccuracyChanged(s: Sensor?, accuracy: Int) {}
    }

    // TYPE_GRAVITY has hand movement already removed; the plain accelerometer is the fallback
    private fun tiltSensor(): Sensor? =
        sensors?.getDefaultSensor(Sensor.TYPE_GRAVITY) ?: sensors?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)

    // ---------- what the web page may ask of the app; nothing here reaches anything private ----------

    @Suppress("unused")
    private inner class Bridge {
        @JavascriptInterface
        fun tiltSupported(): Boolean = !tvMode && tiltSensor() != null

        @JavascriptInterface
        fun recall(key: String): String = prefs.getString("page.$key", "") ?: ""

        @JavascriptInterface
        fun remember(key: String, value: String) {
            if (key.length <= 20 && value.length <= 200) prefs.edit().putString("page.$key", value).apply()
        }

        @JavascriptInterface
        fun changeTv() = runOnUiThread { chooseTv() }

        @JavascriptInterface
        fun findTv() = runOnUiThread { if (!tvMode && connectScreen.visibility != View.VISIBLE) this@MainActivity.findTv(quietly = true) }

        /** The page decides: the screen stays on while someone plays, and may sleep when nobody does */
        @JavascriptInterface
        fun awake(on: Boolean) = runOnUiThread { keepScreenOn(on) }

        /** "120,40,200" = shake, pause, shake (milliseconds) */
        @JavascriptInterface
        fun buzz(pattern: String) {
            if (tvMode) return
            val times = longArrayOf(0L) + pattern.split(',').take(12).mapNotNull { it.trim().toLongOrNull()?.coerceIn(1L, 400L) }
            if (times.size < 2) return
            @Suppress("DEPRECATION")
            val motor = getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            try {
                if (Build.VERSION.SDK_INT >= 26) motor.vibrate(VibrationEffect.createWaveform(times, -1))
                else @Suppress("DEPRECATION") motor.vibrate(times, -1)
            } catch (e: Exception) { /* no vibration on this device */ }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // tilting never touches the screen, so without this the phone would go to sleep mid-ride
        keepScreenOn(true)
        fullScreen()
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.web)
        connectScreen = findViewById(R.id.connect_screen)
        spinner = findViewById(R.id.spinner)
        status = findViewById(R.id.status)
        hint = findViewById(R.id.hint)
        choices = findViewById(R.id.choices)
        manual = findViewById(R.id.manual)
        addressInput = findViewById(R.id.address_input)
        retryBtn = findViewById(R.id.retry_btn)

        // test builds only: lets the device test look inside the page (over a USB/adb link)
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) WebView.setWebContentsDebuggingEnabled(true)
        webView.setBackgroundColor(Color.rgb(13, 19, 34))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = false
        }
        webView.addJavascriptInterface(Bridge(), "Android")
        webView.webChromeClient = WebChromeClient()
        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                if (pageFailed || url == null || !url.startsWith("http")) return
                connectScreen.visibility = View.GONE
                webView.requestFocus() // so the TV remote's buttons reach the game
            }

            override fun onReceivedError(view: WebView?, request: WebResourceRequest?, error: WebResourceError?) {
                if (request?.isForMainFrame != true) return
                pageFailed = true
                if (tvMode) showConnect(getString(R.string.server_failed, error?.description ?: "?"), busy = false)
                else webView.postDelayed({ if (pageFailed && connectScreen.visibility == View.VISIBLE) findTv() }, 700)
            }

            // The TV ran out of memory and Android removed the page: start it again. The phone reconnects by itself.
            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                recreate()
                return true
            }
        }
        webView.setOnKeyListener { _, keyCode, event ->
            if (keyCode == KeyEvent.KEYCODE_BACK && connectScreen.visibility != View.VISIBLE) {
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) goBack()
                true
            } else {
                false
            }
        }
        retryBtn.setOnClickListener { if (tvMode) startTvServer() else openTyped() }
        addressInput.setOnEditorActionListener { _, _, _ -> openTyped(); true }

        if (tvMode) {
            startTvServer()
        } else {
            showConnect(getString(R.string.searching))
            stayOnWifi()
        }
    }

    // ---------- Fire TV: the game server runs inside this app ----------

    private fun assetSource() = MiniServer.AssetSource { path -> assets.open("web$path").use { it.readBytes() } }

    private fun tvName(): String? =
        (if (Build.VERSION.SDK_INT >= 25) Settings.Global.getString(contentResolver, Settings.Global.DEVICE_NAME) else null) ?: Build.MODEL

    private fun startTvServer() {
        showConnect(getString(R.string.starting_server))
        thread {
            try {
                val s = server ?: MiniServer(assetSource(), tvName())
                val port = try {
                    s.start(MiniServer.DEFAULT_HTTP_PORT)
                } catch (e: java.net.BindException) {
                    s.start(0)
                }
                server = s
                runOnUiThread { load("http://127.0.0.1:$port/") }
            } catch (e: Exception) {
                runOnUiThread { showConnect(getString(R.string.server_failed, e.message ?: "?"), busy = false) }
            }
        }
    }

    // ---------- phone: find the TV and open its handlebar page ----------

    /** Keeps looking until a TV answers, so it does not matter which app is opened first. */
    private fun findTv(quietly: Boolean = false) {
        val mine = ++search
        if (!quietly) {
            choosing = false
            showConnect(getString(R.string.searching))
        }
        thread {
            var round = 0
            while (search == mine && !(quietly && round >= 8)) {
                val found = try {
                    Discovery.look(prefs.getString("tv", null), round)
                } catch (e: Exception) {
                    emptyList()
                }
                if (search != mine) return@thread
                if (found.isNotEmpty()) {
                    runOnUiThread { if (search == mine) onFound(found, quietly) }
                    return@thread
                }
                round++
                if (round == 2 && !quietly) runOnUiThread { if (search == mine) explain() }
                if (round == 60 && !quietly) runOnUiThread { if (search == mine) keepScreenOn(false) } // a few minutes without a TV
                Thread.sleep(500)
            }
        }
    }

    private fun onFound(tvs: List<Discovery.TvInfo>, quietly: Boolean) {
        val last = prefs.getString("tv", null)
        val tv = tvs.singleOrNull() ?: tvs.firstOrNull { it.address() == last }
        if (quietly) { // the page reconnects by itself, unless the TV has moved to another address
            if (tv == null || tv.address() == last) return
            val mine = search
            webView.evaluateJavascript("!!(window.__brLost && window.__brLost())") { lost -> if (lost == "true" && search == mine) open(tv) }
        } else if (tv != null) {
            open(tv)
        } else {
            offer(tvs)
        }
    }

    private fun chooseTv() {
        val mine = ++search
        choosing = true
        showConnect(getString(R.string.searching))
        thread {
            val tvs = try { Discovery.everyone() } catch (e: Exception) { emptyList() }
            runOnUiThread {
                if (search != mine) return@runOnUiThread
                if (tvs.isEmpty()) findTv() else offer(tvs)
            }
        }
    }

    private fun offer(tvs: List<Discovery.TvInfo>) {
        choosing = true
        showConnect(getString(R.string.which_tv), busy = false)
        for (tv in tvs) {
            val b = Button(this)
            b.text = tv.toString()
            b.isAllCaps = false
            b.textSize = 18f
            b.setOnClickListener { open(tv) }
            choices.addView(b)
        }
        manual.visibility = View.VISIBLE
    }

    private fun explain() {
        hint.text = getString(if (onWifi) R.string.search_hint else R.string.no_wifi)
        hint.visibility = View.VISIBLE
        manual.visibility = View.VISIBLE
    }

    private fun openTyped() {
        val tv = Discovery.parse(addressInput.text.toString())
        if (tv == null) {
            hint.text = getString(R.string.bad_address)
            hint.visibility = View.VISIBLE
        } else {
            open(tv)
        }
    }

    private fun open(tv: Discovery.TvInfo) {
        search++
        choosing = false
        keepScreenOn(true)
        prefs.edit().putString("tv", tv.address()).apply()
        showConnect(getString(R.string.connecting_to, tv.name))
        load("http://${tv.address()}/remote")
    }

    /** Games stay on the home Wi-Fi, even when the phone would rather use mobile data (Wi-Fi without internet). */
    private fun stayOnWifi() {
        try {
            val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build()
            connectivity?.registerNetworkCallback(request, wifiWatch)
        } catch (e: Exception) { /* then the phone decides */ }
    }

    private val wifiWatch = object : ConnectivityManager.NetworkCallback() {
        override fun onAvailable(network: Network) {
            onWifi = true
            connectivity?.bindProcessToNetwork(network)
        }

        override fun onLost(network: Network) {
            onWifi = false
            connectivity?.bindProcessToNetwork(null)
        }
    }

    // ---------- shared ----------

    /**
     * To save power Wi-Fi naps between messages, which a player feels as lag. Not while the game is on screen.
     * The TV also has to ask for messages meant for everyone, or it never hears a phone looking for it.
     */
    private fun keepWifiAwake(on: Boolean) {
        try {
            if (on) {
                @Suppress("DEPRECATION")
                val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY else WifiManager.WIFI_MODE_FULL_HIGH_PERF
                val lock = wifiLock ?: wifi?.createWifiLock(mode, "bikeride:link")?.also { it.setReferenceCounted(false); wifiLock = it }
                lock?.acquire()
                if (tvMode) {
                    val all = multicastLock ?: wifi?.createMulticastLock("bikeride:find")?.also { it.setReferenceCounted(false); multicastLock = it }
                    all?.acquire()
                }
            } else {
                wifiLock?.let { if (it.isHeld) it.release() }
                multicastLock?.let { if (it.isHeld) it.release() }
            }
        } catch (e: Exception) { /* the game still works, just less snappy */ }
    }

    private fun keepScreenOn(on: Boolean) {
        if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    // Back pauses a ride first (easy to hit by accident while gripping the phone), then leaves
    private fun goBack() {
        webView.evaluateJavascript("!!(window.__brBack && window.__brBack())") { handled ->
            if (handled != "true") finish()
        }
    }

    // Back from "choose another TV" returns to the TV that is still connected
    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (keyCode == KeyEvent.KEYCODE_BACK && choosing && !pageFailed && webView.url != null) {
            search++
            choosing = false
            connectScreen.visibility = View.GONE
            webView.requestFocus()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    private fun load(url: String) {
        pageFailed = false
        webView.loadUrl(url)
    }

    private fun showConnect(text: String, busy: Boolean = true) {
        status.text = text
        spinner.visibility = if (busy) View.VISIBLE else View.GONE
        hint.visibility = View.GONE
        choices.removeAllViews()
        manual.visibility = if (tvMode && !busy) View.VISIBLE else View.GONE
        addressInput.visibility = if (tvMode) View.GONE else View.VISIBLE
        retryBtn.setText(if (tvMode) R.string.try_again else R.string.connect)
        connectScreen.visibility = View.VISIBLE
        if (tvMode && !busy) retryBtn.requestFocus()
    }

    @Suppress("DEPRECATION")
    private fun fullScreen() {
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                View.SYSTEM_UI_FLAG_LAYOUT_STABLE
        )
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) fullScreen()
    }

    override fun onResume() {
        super.onResume()
        keepWifiAwake(true)
        if (!tvMode) {
            tiltSensor()?.let { sensors?.registerListener(tiltListener, it, 10_000) } // 100 times a second
            if (connectScreen.visibility == View.VISIBLE && !(choosing && choices.childCount > 0)) findTv()
        }
        webView.onResume()
    }

    override fun onPause() {
        super.onPause()
        keepWifiAwake(false)
        if (!tvMode) {
            sensors?.unregisterListener(tiltListener)
            search++
        }
        webView.onPause()
    }

    override fun onDestroy() {
        search++
        if (!tvMode) {
            try { connectivity?.unregisterNetworkCallback(wifiWatch) } catch (e: Exception) { /* was never registered */ }
            connectivity?.bindProcessToNetwork(null)
        }
        server?.stop()
        webView.destroy()
        super.onDestroy()
    }
}
