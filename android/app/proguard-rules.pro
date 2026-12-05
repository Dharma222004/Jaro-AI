-keepattributes *Annotation*
-keepclassmembers class com.jaroai.app.MainActivity$JaroNativeBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
