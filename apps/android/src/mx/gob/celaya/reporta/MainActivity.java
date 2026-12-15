package mx.gob.celaya.reporta;

import android.Manifest;
import android.app.Activity;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.view.View;
import android.widget.ImageView;
import java.net.InetSocketAddress;
import java.net.Socket;
import android.view.WindowInsets;
import android.webkit.GeolocationPermissions;
import android.net.http.SslError;
import android.webkit.PermissionRequest;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

/**
 * Thin native shell around the Celaya Reporta PWA.
 * 1) Wi-Fi: https://<pc>:8443 — self-signed certificate pinned by SHA-256, so the page is a secure context
 *    (camera / mic / GPS) without trusting any other certificate.
 * 2) USB fallback: http://localhost:8081 through `adb reverse`.
 * 0) Cloud: BuildConfig.CLOUD_URL (public HTTPS) when set at build time; the two below are the fallback.
 * The PC address is editable from the "sin conexión" screen and remembered.
 */
public class MainActivity extends Activity {
    private static final String USB_URL = "http://localhost:8081/";
    private static final int HTTPS_PORT = 8443;
    private static final int REQ_FILE = 1, REQ_PERMS = 2;

    private WebView web;
    private View splash;
    private ValueCallback<Uri[]> fileCallback;
    private Uri cameraUri;
    private PermissionRequest pendingWebPerm;
    private int attempt;
    private final android.os.Handler ui = new android.os.Handler(android.os.Looper.getMainLooper());
    // A firewall that drops packets would leave a blank screen until the TCP timeout; give up sooner.
    private final Runnable connectTimeout = () -> { web.stopLoading(); nextOrOffline(web); };

    private void load(String url) {
        ui.removeCallbacks(connectTimeout);
        // The cloud server may be waking from scale-to-zero, so it gets more time than the LAN.
        ui.postDelayed(connectTimeout, attempt < 0 ? 15000 : 6000);
        web.loadUrl(url);
    }

    private String serverHost() {
        return getSharedPreferences("celaya", MODE_PRIVATE).getString("host", BuildConfig.LAN_HOST);
    }

    private String wifiUrl() { return "https://" + serverHost() + ":" + HTTPS_PORT + "/"; }

    /** True when something accepts TCP on host:port within the timeout (cheap reachability probe). */
    private static boolean reachable(String host, int port, int timeoutMs) {
        try (Socket sock = new Socket()) {
            sock.connect(new InetSocketAddress(host, port), timeoutMs);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Probes Wi-Fi (pinned HTTPS) and USB (adb reverse) in parallel and loads the first that answers,
     * instead of waiting the full timeout on an unreachable Wi-Fi address before trying the cable.
     */
    /** Dev fallbacks (LAN / USB) exist only in builds without a cloud URL, or debug builds. */
    private static boolean lanAllowed() { return BuildConfig.CLOUD_URL.isEmpty() || BuildConfig.DEBUG; }

    private static final java.util.regex.Pattern PRIVATE_IPV4 =
            java.util.regex.Pattern.compile("^(10|127)(\\.\\d{1,3}){3}$|^192\\.168(\\.\\d{1,3}){2}$|^172\\.(1[6-9]|2\\d|3[01])(\\.\\d{1,3}){2}$");

    /** Origins allowed to stay in the WebView and receive camera / mic / location: our servers only. */
    private boolean trusted(Uri u) {
        if (u == null) return false;
        String scheme = u.getScheme(), host = u.getHost() == null ? "" : u.getHost();
        if (!BuildConfig.CLOUD_URL.isEmpty()) {
            Uri c = Uri.parse(BuildConfig.CLOUD_URL);
            if ("https".equals(scheme) && host.equals(c.getHost())) return true;
        }
        if (!lanAllowed()) return false;
        if ("http".equals(scheme) && host.equals("localhost") && (u.getPort() == 8081)) return true;
        return "https".equals(scheme) && host.equals(serverHost()) && u.getPort() == HTTPS_PORT;
    }

    private boolean offlineShown;

    private void connect() {
        // Primary: the public cloud deployment (works anywhere, PC off). The LAN/USB dev server is the fallback.
        if (!BuildConfig.CLOUD_URL.isEmpty()) { attempt = -1; load(BuildConfig.CLOUD_URL); return; }
        connectLan();
    }

    private void connectLan() {
        attempt = 0;
        final String host = serverHost();
        if (host.isEmpty()) { attempt = 1; load(USB_URL); return; }
        new Thread(() -> {
            final boolean[] usb = {false}, wifi = {false};
            Thread wifiProbe = new Thread(() -> wifi[0] = reachable(host, HTTPS_PORT, 1500));
            Thread usbProbe = new Thread(() -> usb[0] = reachable("127.0.0.1", 8081, 800));
            wifiProbe.start(); usbProbe.start();
            try {
                usbProbe.join(900);
                // With a cable available, give Wi-Fi only a short head start; otherwise wait for it.
                wifiProbe.join(usb[0] ? 250 : 1600);
            } catch (InterruptedException ignored) {}
            final boolean useUsb = !wifi[0] && usb[0];
            ui.post(() -> {
                if (useUsb) { attempt = 1; load(USB_URL); }
                else load(wifiUrl());
            });
        }).start();
    }

    private void hideSplash() {
        if (splash == null || splash.getVisibility() != View.VISIBLE) return;
        splash.animate().alpha(0f).setDuration(220).withEndAction(() -> splash.setVisibility(View.GONE)).start();
    }

    private void nextOrOffline(WebView view) {
        ui.removeCallbacks(connectTimeout);
        if (attempt < 0 && lanAllowed()) { connectLan(); return; }
        if (attempt < 0) attempt = 1;
        attempt++;
        if (attempt == 1 && lanAllowed() && !serverHost().isEmpty()) load(USB_URL);
        else { offlineShown = true; view.loadDataWithBaseURL(null, offlineHtml(serverHost()), "text/html", "utf-8", null); hideSplash(); }
    }

    private static boolean pinned(SslError error) {
        try {
            java.security.cert.X509Certificate x = error.getCertificate().getX509Certificate();
            if (x == null) return false;
            byte[] d = java.security.MessageDigest.getInstance("SHA-256").digest(x.getEncoded());
            StringBuilder hex = new StringBuilder();
            for (byte b : d) hex.append(String.format("%02x", b));
            return hex.toString().equals(BuildConfig.CERT_SHA256);
        } catch (Exception e) {
            return false;
        }
    }

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        boolean night = (getResources().getConfiguration().uiMode & android.content.res.Configuration.UI_MODE_NIGHT_MASK)
                == android.content.res.Configuration.UI_MODE_NIGHT_YES;
        int bg = Color.parseColor(night ? "#0f172a" : "#f4f6f8");
        getWindow().setStatusBarColor(bg);
        getWindow().setNavigationBarColor(night ? bg : Color.WHITE);
        getWindow().getDecorView().setSystemUiVisibility(night ? 0
                : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR);

        web = new WebView(this);
        web.setBackgroundColor(bg);
        // Android 15+ forces edge-to-edge; WebView ignores its own padding, so inset a container instead.
        android.widget.FrameLayout root = new android.widget.FrameLayout(this);
        root.setBackgroundColor(bg);
        root.addView(web, new android.widget.FrameLayout.LayoutParams(-1, -1));
        // Native splash with the dove: visible from the first frame until the page paints.
        ImageView dove = new ImageView(this);
        dove.setImageResource(R.drawable.splash_dove);
        dove.setScaleType(ImageView.ScaleType.CENTER);
        dove.setBackgroundColor(bg);
        splash = dove;
        root.addView(splash, new android.widget.FrameLayout.LayoutParams(-1, -1));
        dove.setScaleX(0.92f); dove.setScaleY(0.92f);
        dove.animate().scaleX(1f).scaleY(1f).setDuration(600).start();
        root.setOnApplyWindowInsetsListener((v, insets) -> {
            int ime = Math.max(insets.getSystemWindowInsetBottom(), 0);
            v.setPadding(0, insets.getSystemWindowInsetTop(), 0, ime);
            return insets;
        });
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setGeolocationEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setUserAgentString(s.getUserAgentString() + " CelayaReportaAndroid/1.0");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                if (pinned(error)) handler.proceed(); // our own PC's certificate, nothing else
                else handler.cancel();
            }

            @Override
            public void onPageCommitVisible(WebView view, String url) {
                if (url != null && url.startsWith("http")) offlineShown = false;
                ui.removeCallbacks(connectTimeout); // server answered
                hideSplash();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame()) nextOrOffline(view);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                String scheme = u.getScheme();
                String host = u.getHost() == null ? "" : u.getHost();
                if ("celaya".equals(scheme)) {
                    // Only our own offline screen may retry or change the PC address, never a remote page.
                    if (!offlineShown) return true;
                    String h = u.getQueryParameter("host");
                    if (h != null && lanAllowed()) {
                        h = h.trim().replaceAll("^https?://", "").replaceAll("[:/].*$", "");
                        if (h.isEmpty() || PRIVATE_IPV4.matcher(h).matches())
                            getSharedPreferences("celaya", MODE_PRIVATE).edit().putString("host", h).apply();
                    }
                    connect();
                    return true;
                }
                if (trusted(u)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception ignored) {}
                return true; // tel:, external sites (JUMAPA, etc.) open outside the app
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
                if (!trusted(Uri.parse(origin))) { cb.invoke(origin, false, false); return; }
                ensurePerms(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION);
                cb.invoke(origin, true, false);
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!trusted(request.getOrigin())) { request.deny(); return; }
                pendingWebPerm = request;
                if (hasPerm(Manifest.permission.RECORD_AUDIO) && hasPerm(Manifest.permission.CAMERA)) grantWebPerm();
                else ensurePerms(Manifest.permission.RECORD_AUDIO, Manifest.permission.CAMERA);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent picker = params.createIntent();
                Intent chooser = picker;
                if (params.isCaptureEnabled() || hasPerm(Manifest.permission.CAMERA)) {
                    Intent cam = cameraIntent();
                    if (params.isCaptureEnabled() && cam != null) chooser = cam;
                    else if (cam != null) {
                        chooser = Intent.createChooser(picker, "Evidencia");
                        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[]{cam});
                    }
                }
                try { startActivityForResult(chooser, REQ_FILE); }
                catch (Exception e) { fileCallback = null; return false; }
                return true;
            }
        });

        if (android.os.Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::handleBack);
        }

        ensurePerms(Manifest.permission.CAMERA, Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.RECORD_AUDIO);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        ui.postDelayed(this::hideSplash, 8000); // never leave the splash stuck
        if (saved != null) web.restoreState(saved);
        else connect();
    }

    private Intent cameraIntent() {
        if (!hasPerm(Manifest.permission.CAMERA)) return null;
        ContentValues v = new ContentValues();
        v.put(MediaStore.Images.Media.DISPLAY_NAME, "reporte_" + System.currentTimeMillis() + ".jpg");
        v.put(MediaStore.Images.Media.MIME_TYPE, "image/jpeg");
        cameraUri = getContentResolver().insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, v);
        if (cameraUri == null) return null;
        Intent i = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
        i.putExtra(MediaStore.EXTRA_OUTPUT, cameraUri);
        i.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        return i;
    }

    @Override
    protected void onActivityResult(int req, int result, Intent data) {
        if (req != REQ_FILE || fileCallback == null) { super.onActivityResult(req, result, data); return; }
        Uri[] out = null;
        if (result == RESULT_OK) {
            if (data != null && data.getData() != null) out = new Uri[]{data.getData()};
            else if (data != null && data.getClipData() != null && data.getClipData().getItemCount() > 0)
                out = new Uri[]{data.getClipData().getItemAt(0).getUri()};
            else if (cameraUri != null) out = new Uri[]{cameraUri};
        } else if (cameraUri != null) {
            try { getContentResolver().delete(cameraUri, null, null); } catch (Exception ignored) {}
        }
        cameraUri = null;
        fileCallback.onReceiveValue(out);
        fileCallback = null;
    }

    private boolean hasPerm(String p) { return checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED; }

    private void ensurePerms(String... perms) {
        java.util.ArrayList<String> need = new java.util.ArrayList<>();
        for (String p : perms) if (!hasPerm(p)) need.add(p);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), REQ_PERMS);
    }

    private void grantWebPerm() {
        if (pendingWebPerm == null) return;
        pendingWebPerm.grant(pendingWebPerm.getResources());
        pendingWebPerm = null;
    }

    @Override
    public void onRequestPermissionsResult(int req, String[] perms, int[] results) {
        if (pendingWebPerm != null) {
            if (hasPerm(Manifest.permission.RECORD_AUDIO)) grantWebPerm();
            else { pendingWebPerm.deny(); pendingWebPerm = null; }
        }
    }

    /**
     * Back walks the app's own screens (detail → list → Inicio) through window.celayaBack();
     * only on Inicio does it leave, and then it just sends the app to the background.
     * Android 13+ with targetSdk 36 uses predictive back and never calls onBackPressed, hence the callback.
     */
    private void handleBack() {
        if (offlineShown || web == null) { moveTaskToBack(true); return; }
        web.evaluateJavascript("(window.celayaBack && window.celayaBack()) ? 1 : 0", r -> {
            if (!"1".equals(r)) moveTaskToBack(true);
        });
    }

    @Override
    public void onBackPressed() { handleBack(); }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    private static String offlineHtml(String host) {
        String h = android.text.TextUtils.htmlEncode(host);
        return "<html><head><meta name=viewport content='width=device-width,initial-scale=1'></head>"
                + "<body style=\"font-family:sans-serif;background:#f4f6f8;color:#0f172a;padding:32px 24px;text-align:center\">"
                + "<h2 style='color:#911e3c'>Sin conexión con el servidor</h2>"
                + "<p style='color:#5b6779;line-height:1.5'>Revisa que la PC tenga el servidor encendido y que el teléfono "
                + "esté en la misma red Wi-Fi. Si cambió la dirección de la PC, escríbela aquí:</p>"
                + "<input id=h value='" + h + "' inputmode=decimal placeholder='192.168.1.20' "
                + "style='width:100%;box-sizing:border-box;margin-top:12px;padding:14px;border:0;border-radius:14px;"
                + "background:#eaeef3;font-size:18px;text-align:center'>"
                + "<button onclick=\"location.href='celaya://connect?host='+encodeURIComponent(document.getElementById('h').value)\" "
                + "style='width:100%;margin-top:16px;padding:16px;border:0;border-radius:16px;background:#911e3c;color:#fff;"
                + "font-size:17px;font-weight:600'>Conectar</button></body></html>";
    }
}
