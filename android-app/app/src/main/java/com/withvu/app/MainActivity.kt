package com.withvu.app

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private var isInCall = false
    private var activeRoomName: String = "Phòng gọi"

    private var pendingWebPermissionRequest: PermissionRequest? = null
    private var pendingStartCallAfterMicGrant = false
    private var fileUploadCallback: ValueCallback<Array<Uri>>? = null

    private val permissionLauncher = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions()
    ) { grants ->
        val pendingReq = pendingWebPermissionRequest
        pendingWebPermissionRequest = null

        if (pendingReq != null) {
            val grantedResources = pendingReq.resources.filter { resource ->
                when (resource) {
                    PermissionRequest.RESOURCE_AUDIO_CAPTURE ->
                        hasPermission(Manifest.permission.RECORD_AUDIO)
                    PermissionRequest.RESOURCE_VIDEO_CAPTURE ->
                        hasPermission(Manifest.permission.CAMERA)
                    else -> true
                }
            }.toTypedArray()

            if (grantedResources.isNotEmpty()) {
                pendingReq.grant(grantedResources)
            } else {
                pendingReq.deny()
            }
        }

        if (pendingStartCallAfterMicGrant && hasPermission(Manifest.permission.RECORD_AUDIO)) {
            pendingStartCallAfterMicGrant = false
            if (isInCall) {
                CallForegroundService.start(this, activeRoomName)
            }
        } else if (grants[Manifest.permission.RECORD_AUDIO] == true && isInCall) {
            CallForegroundService.start(this, activeRoomName)
        }
    }

    private val fileChooserLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) { result ->
        val callback = fileUploadCallback
        fileUploadCallback = null
        if (callback == null) return@registerForActivityResult

        val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
        callback.onReceiveValue(uris)
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this).apply {
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            )
            setBackgroundColor(Color.parseColor("#0F1115"))
        }
        setContentView(webView)

        // Respect status bar / navigation bar / keyboard insets cleanly on Android 15 edge-to-edge
        ViewCompat.setOnApplyWindowInsetsListener(webView) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
            )
            view.updatePadding(
                left = bars.left,
                top = bars.top,
                right = bars.right,
                bottom = bars.bottom
            )
            insets
        }

        configureWebView()
        requestStartupPermissions()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else if (isInCall) {
                    // Minimize instead of killing the activity when an active call is running
                    moveTaskToBack(true)
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                }
            }
        })

        if (!handleAuthDeepLink(intent)) {
            webView.loadUrl(BuildConfig.APP_BASE_URL)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthDeepLink(intent)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        webView.resumeTimers()
    }

    override fun onPause() {
        // CRITICAL: Never call webView.onPause() or pauseTimers() during an active call!
        // Keeping WebView timers & WebRTC audio threads active under CallForegroundService
        // allows microphone & speaker to run continuously while the user switches apps.
        if (!isInCall) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onDestroy() {
        isInCall = false
        CallForegroundService.stop(this)
        pendingWebPermissionRequest?.deny()
        pendingWebPermissionRequest = null
        fileUploadCallback?.onReceiveValue(null)
        fileUploadCallback = null
        webView.destroy()
        super.onDestroy()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
            allowContentAccess = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportMultipleWindows(false)
            // Keep clean modern Chrome mobile UA identifier plus WithVuAndroid marker
            userAgentString = "$userAgentString WithVuAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(WithVuJsBridge(), "WithVuNative")

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(
                view: WebView?,
                request: WebResourceRequest?
            ): Boolean {
                val uri = request?.url ?: return false
                val host = uri.host?.lowercase().orEmpty()
                val baseHost = Uri.parse(BuildConfig.APP_BASE_URL).host?.lowercase().orEmpty()

                if (uri.scheme == "withvu") {
                    handleAuthDeepLink(Intent(Intent.ACTION_VIEW, uri))
                    return true
                }

                // Keep our own app and Supabase auth pages inside WebView
                if (host == baseHost || host.endsWith(".supabase.co")) {
                    return false
                }

                // Google OAuth blocks embedded WebViews (403 disallowed_useragent): open Chrome Custom Tabs
                if (host.contains("google.com") || host.contains("googleapis.com")) {
                    openInCustomTab(uri)
                    return true
                }

                // Open external links in the user's default browser / Custom Tabs
                openInCustomTab(uri)
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest?) {
                if (request == null) return
                runOnUiThread {
                    val neededAndroidPermissions = mutableListOf<String>()
                    for (resource in request.resources) {
                        when (resource) {
                            PermissionRequest.RESOURCE_AUDIO_CAPTURE -> {
                                if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
                                    neededAndroidPermissions.add(Manifest.permission.RECORD_AUDIO)
                                }
                            }
                            PermissionRequest.RESOURCE_VIDEO_CAPTURE -> {
                                if (!hasPermission(Manifest.permission.CAMERA)) {
                                    neededAndroidPermissions.add(Manifest.permission.CAMERA)
                                }
                            }
                        }
                    }

                    if (neededAndroidPermissions.isEmpty()) {
                        request.grant(request.resources)
                    } else {
                        pendingWebPermissionRequest?.deny()
                        pendingWebPermissionRequest = request
                        permissionLauncher.launch(neededAndroidPermissions.toTypedArray())
                    }
                }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                if (request != null && pendingWebPermissionRequest == request) {
                    pendingWebPermissionRequest = null
                }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?
            ): Boolean {
                fileUploadCallback?.onReceiveValue(null)
                fileUploadCallback = filePathCallback
                if (filePathCallback == null || fileChooserParams == null) {
                    fileUploadCallback = null
                    return false
                }
                return try {
                    fileChooserLauncher.launch(fileChooserParams.createIntent())
                    true
                } catch (_: Exception) {
                    fileUploadCallback = null
                    false
                }
            }
        }
    }

    private fun requestStartupPermissions() {
        val toRequest = mutableListOf<String>()
        if (!hasPermission(Manifest.permission.RECORD_AUDIO)) {
            toRequest.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !hasPermission(Manifest.permission.POST_NOTIFICATIONS)
        ) {
            toRequest.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (toRequest.isNotEmpty()) {
            permissionLauncher.launch(toRequest.toTypedArray())
        }
    }

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(this, permission) ==
            PackageManager.PERMISSION_GRANTED
    }

    private fun handleAuthDeepLink(intent: Intent?): Boolean {
        val data = intent?.data ?: return false
        if (data.scheme != "withvu" || data.host != "auth") return false

        val query = data.encodedQuery
        val callbackUrl = if (!query.isNullOrBlank()) {
            "${BuildConfig.APP_BASE_URL}/auth/callback?$query"
        } else {
            BuildConfig.APP_BASE_URL
        }
        webView.loadUrl(callbackUrl)
        return true
    }

    private fun openInCustomTab(uri: Uri) {
        try {
            val customTabsIntent = CustomTabsIntent.Builder()
                .setShowTitle(true)
                .build()
            customTabsIntent.launchUrl(this, uri)
        } catch (_: Exception) {
            try {
                startActivity(Intent(Intent.ACTION_VIEW, uri))
            } catch (_: Exception) {
                // Ignore if no browser is installed
            }
        }
    }

    inner class WithVuJsBridge {
        @JavascriptInterface
        fun isNativeApp(): Boolean = true

        @JavascriptInterface
        fun getVersion(): String = BuildConfig.VERSION_NAME

        @JavascriptInterface
        fun startCallService(roomName: String?) {
            runOnUiThread {
                isInCall = true
                activeRoomName = roomName?.takeIf { it.isNotBlank() } ?: "Phòng gọi"
                if (hasPermission(Manifest.permission.RECORD_AUDIO)) {
                    CallForegroundService.start(this@MainActivity, activeRoomName)
                } else {
                    pendingStartCallAfterMicGrant = true
                    val req = mutableListOf(Manifest.permission.RECORD_AUDIO)
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                        !hasPermission(Manifest.permission.POST_NOTIFICATIONS)
                    ) {
                        req.add(Manifest.permission.POST_NOTIFICATIONS)
                    }
                    permissionLauncher.launch(req.toTypedArray())
                }
            }
        }

        @JavascriptInterface
        fun stopCallService() {
            runOnUiThread {
                isInCall = false
                pendingStartCallAfterMicGrant = false
                CallForegroundService.stop(this@MainActivity)
            }
        }

        @JavascriptInterface
        fun openExternalAuth(url: String?) {
            val target = url?.takeIf { it.startsWith("https://") } ?: return
            runOnUiThread {
                openInCustomTab(Uri.parse(target))
            }
        }
    }
}
