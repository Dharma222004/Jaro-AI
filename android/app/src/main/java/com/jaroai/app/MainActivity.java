package com.jaroai.app;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends AppCompatActivity {

    private static final String APP_HOST = "jaro-ai.vercel.app";

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    private LinearLayout splashOverlay;
    private ValueCallback<Uri[]> filePathCallback;
    private volatile boolean canPullRefresh = false;
    private boolean splashDismissed = false;

    private final ActivityResultLauncher<Intent> filePickerLauncher =
            registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
                if (filePathCallback == null) return;
                Uri[] results = null;
                if (result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
                    Intent data = result.getData();
                    if (data.getClipData() != null) {
                        ClipData clip = data.getClipData();
                        List<Uri> list = new ArrayList<>();
                        for (int i = 0; i < clip.getItemCount(); i++) {
                            Uri uri = clip.getItemAt(i).getUri();
                            if (uri != null) list.add(uri);
                        }
                        if (!list.isEmpty()) results = list.toArray(new Uri[0]);
                    } else if (data.getData() != null) {
                        results = new Uri[]{data.getData()};
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            });

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);
        applySystemBarTheme("dark");

        setContentView(R.layout.activity_main);

        webView = findViewById(R.id.webView);
        webView.setFocusable(true);
        webView.setFocusableInTouchMode(true);
        swipeRefresh = findViewById(R.id.swipeRefresh);
        splashOverlay = findViewById(R.id.splashOverlay);

        swipeRefresh.setColorSchemeColors(Color.parseColor("#3B82F6"), Color.parseColor("#10B981"));
        swipeRefresh.setProgressBackgroundColorSchemeColor(Color.parseColor("#121A25"));
        swipeRefresh.setOnChildScrollUpCallback((parent, child) -> !canPullRefresh);
        swipeRefresh.setOnRefreshListener(() -> {
            if (webView != null) {
                webView.reload();
            }
        });

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setDisplayZoomControls(false);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_DEFAULT);

        webView.addJavascriptInterface(new JaroNativeBridge(), "JaroNativeBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(@NonNull WebView view, @NonNull WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost();
                if (host != null && (host.equalsIgnoreCase(APP_HOST) || host.endsWith(".vercel.app"))) {
                    return false;
                }
                if ("file".equalsIgnoreCase(uri.getScheme())) {
                    return false;
                }
                try {
                    Intent external = new Intent(Intent.ACTION_VIEW, uri);
                    startActivity(external);
                } catch (Exception ignored) {
                }
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                CookieManager.getInstance().flush();
                if (swipeRefresh != null && swipeRefresh.isRefreshing()) {
                    swipeRefresh.setRefreshing(false);
                }
                injectMobileBridgeScript(view);
                dismissSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                super.onReceivedError(view, request, error);
                if (request.isForMainFrame()) {
                    if (swipeRefresh != null && swipeRefresh.isRefreshing()) {
                        swipeRefresh.setRefreshing(false);
                    }
                    dismissSplash();
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                super.onProgressChanged(view, newProgress);
                if (newProgress >= 85) {
                    dismissSplash();
                }
            }

            @Override
            public boolean onShowFileChooser(
                    WebView webView,
                    ValueCallback<Uri[]> filePathCallback,
                    FileChooserParams fileChooserParams
            ) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent;
                try {
                    intent = fileChooserParams.createIntent();
                    if (fileChooserParams.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                    }
                    filePickerLauncher.launch(intent);
                    return true;
                } catch (Exception ex) {
                    MainActivity.this.filePathCallback = null;
                    return false;
                }
            }
        });

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (url == null) return;
            if (url.startsWith("blob:") || url.startsWith("data:")) {
                String filename = URLUtil.guessFileName(url, contentDisposition, mimeType);
                fetchBlobToBridge(url, filename, mimeType != null ? mimeType : "text/csv");
                return;
            }
            try {
                DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
                req.setMimeType(mimeType);
                req.addRequestHeader("User-Agent", userAgent);
                String cookies = CookieManager.getInstance().getCookie(url);
                if (cookies != null) req.addRequestHeader("Cookie", cookies);
                String filename = URLUtil.guessFileName(url, contentDisposition, mimeType);
                req.setTitle(filename);
                req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                req.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, filename);
                DownloadManager dm = (DownloadManager) getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm != null) {
                    dm.enqueue(req);
                    Toast.makeText(this, "Downloading " + filename, Toast.LENGTH_SHORT).show();
                }
            } catch (Exception e) {
                Toast.makeText(this, "Unable to download file", Toast.LENGTH_SHORT).show();
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(BuildConfig.JARO_APP_URL);
        }
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        if (webView != null) {
            webView.saveState(outState);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    private void dismissSplash() {
        if (splashDismissed || splashOverlay == null) return;
        splashDismissed = true;
        runOnUiThread(() -> splashOverlay.animate()
                .alpha(0f)
                .setDuration(220)
                .withEndAction(() -> splashOverlay.setVisibility(View.GONE))
                .start());
    }

    private void applySystemBarTheme(String theme) {
        boolean isLight = "light".equalsIgnoreCase(theme);
        int bgColor = Color.parseColor(isLight ? "#F8FAFC" : "#0B0F14");
        if (webView != null) {
            webView.setBackgroundColor(bgColor);
        }
        getWindow().setStatusBarColor(bgColor);
        getWindow().setNavigationBarColor(bgColor);
        WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(getWindow(), getWindow().getDecorView());
        if (controller != null) {
            controller.setAppearanceLightStatusBars(isLight);
            controller.setAppearanceLightNavigationBars(isLight);
        }
    }

    private void injectMobileBridgeScript(WebView view) {
        String js = "(function(){"
                + "if(window.__jaroMobileBridgeAttached)return;window.__jaroMobileBridgeAttached=true;"
                + "function syncTheme(){try{var t=document.documentElement.getAttribute('data-theme')||localStorage.getItem('jaro_theme')||'dark';if(window.JaroNativeBridge)window.JaroNativeBridge.setTheme(t);}catch(e){}}"
                + "syncTheme();"
                + "new MutationObserver(syncTheme).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme','class']});"
                + "var touchingChart=false;"
                + "document.addEventListener('touchstart',function(ev){touchingChart=!!(ev.target&&ev.target.closest&&ev.target.closest('.technical-chart-card,.screener-table-wrap'));if(touchingChart&&window.JaroNativeBridge)window.JaroNativeBridge.setCanPullRefresh(false);},{passive:true});"
                + "function updateScrollTop(){"
                + "  try{"
                + "    if(touchingChart)return;"
                + "    var el=document.querySelector('.assistant-messages');"
                + "    var atTop = el ? (el.scrollTop <= 2) : (window.scrollY <= 2);"
                + "    if(window.JaroNativeBridge) window.JaroNativeBridge.setCanPullRefresh(!!atTop);"
                + "  }catch(e){}"
                + "}"
                + "document.addEventListener('touchend',function(){touchingChart=false;setTimeout(updateScrollTop,50);},{passive:true});"
                + "document.addEventListener('scroll', updateScrollTop, true);"
                + "updateScrollTop();"
                + "document.addEventListener('click', function(ev){"
                + "  var a = ev.target && ev.target.closest ? ev.target.closest('a[download]') : null;"
                + "  if(a && a.href && a.href.startsWith('blob:')){"
                + "    ev.preventDefault();"
                + "    var name = a.getAttribute('download') || 'jaro-export.csv';"
                + "    fetch(a.href).then(function(r){return r.blob();}).then(function(b){"
                + "      var rd=new FileReader();"
                + "      rd.onloadend=function(){if(window.JaroNativeBridge && typeof rd.result==='string'){var parts=rd.result.split(',');window.JaroNativeBridge.saveBase64File(name, b.type||'text/csv', parts[1]||'');}};"
                + "      rd.readAsDataURL(b);"
                + "    }).catch(function(){});"
                + "  }"
                + "}, true);"
                + "})();";
        view.evaluateJavascript(js, null);
    }

    private void fetchBlobToBridge(String blobUrl, String filename, String mimeType) {
        String safeUrl = blobUrl.replace("'", "\\'");
        String safeName = filename.replace("'", "\\'");
        String safeMime = mimeType.replace("'", "\\'");
        String js = "fetch('" + safeUrl + "').then(function(r){return r.blob();}).then(function(b){"
                + "var rd=new FileReader();"
                + "rd.onloadend=function(){if(window.JaroNativeBridge && typeof rd.result==='string'){var p=rd.result.split(',');window.JaroNativeBridge.saveBase64File('" + safeName + "','" + safeMime + "',p[1]||'');}};"
                + "rd.readAsDataURL(b);}).catch(function(){});";
        webView.evaluateJavascript(js, null);
    }

    public class JaroNativeBridge {
        @JavascriptInterface
        public void setTheme(String theme) {
            runOnUiThread(() -> applySystemBarTheme(theme));
        }

        @JavascriptInterface
        public void setCanPullRefresh(boolean value) {
            canPullRefresh = value;
        }

        @JavascriptInterface
        public void retryMain() {
            runOnUiThread(() -> {
                if (webView != null) {
                    webView.loadUrl(BuildConfig.JARO_APP_URL);
                }
            });
        }

        @JavascriptInterface
        public void saveBase64File(String filename, String mimeType, String base64Data) {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                String safeName = (filename == null || filename.trim().isEmpty())
                        ? "jaro-export-" + System.currentTimeMillis() + ".csv"
                        : filename.replaceAll("[^a-zA-Z0-9._-]", "_");

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, mimeType != null && !mimeType.isEmpty() ? mimeType : "text/csv");
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
                    ContentResolver resolver = getContentResolver();
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri != null) {
                        try (OutputStream out = resolver.openOutputStream(uri)) {
                            if (out != null) out.write(bytes);
                        }
                    }
                } else {
                    File downloadsDir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
                    if (!downloadsDir.exists()) downloadsDir.mkdirs();
                    File outFile = new File(downloadsDir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }
                }
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Saved to Downloads: " + safeName, Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                runOnUiThread(() -> Toast.makeText(MainActivity.this, "Export failed", Toast.LENGTH_SHORT).show());
            }
        }
    }
}
