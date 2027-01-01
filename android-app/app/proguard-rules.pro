# Keep JavaScript bridge methods intact if R8/ProGuard is enabled later
-keepclassmembers class com.withvu.app.MainActivity$WithVuJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
