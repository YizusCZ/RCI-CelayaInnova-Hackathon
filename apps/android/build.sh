#!/usr/bin/env bash
# Builds Celaya Reporta APK with the bare Android SDK tools (no Gradle) and optionally installs it.
#   ./build.sh            -> build/celaya-reporta.apk
#   ./build.sh install    -> also adb install + adb reverse tcp:8081 and launch
# CLOUD_URL env (https://…) makes the app use the cloud deployment first, PC off.
# LAN_HOST env overrides the PC address baked in (default: this machine's wlan IP); the app lets the
# user change it later. The server certificate (apps/mobile/.certs/cert.pem) is pinned by SHA-256.
set -euo pipefail
cd "$(dirname "$0")"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
BT="$SDK/build-tools/$(ls "$SDK/build-tools" | sort -V | tail -1)"
JAR="$SDK/platforms/$(ls "$SDK/platforms" | grep '^android-' | sort -V | tail -1)/android.jar"
LAN_IP="$(ip -4 -o addr show 2>/dev/null | awk '$2 ~ /^(wlan|wlp|eth|enp|eno)/ {split($4,a,"/"); print a[1]; exit}')"
LAN_HOST="${LAN_HOST:-$LAN_IP}"
CERT="../mobile/.certs/cert.pem"
if [ ! -f "$CERT" ]; then echo "Falta $CERT: arranca 'npm run dev' una vez para generarlo." >&2; exit 1; fi
CERT_SHA256="$(openssl x509 -in "$CERT" -outform der | sha256sum | cut -d' ' -f1)"
OUT=build
rm -rf "$OUT" && mkdir -p "$OUT/gen/mx/gob/celaya/reporta" "$OUT/classes" "$OUT/dex"

cat > "$OUT/gen/mx/gob/celaya/reporta/BuildConfig.java" <<EOF
package mx.gob.celaya.reporta;
public final class BuildConfig {
  public static final boolean DEBUG = ${DEBUG:-$([ -n "${CLOUD_URL:-}" ] && echo false || echo true)};
  public static final String LAN_HOST = "${LAN_HOST}";
  public static final String CLOUD_URL = "${CLOUD_URL:-}";
  public static final String CERT_SHA256 = "${CERT_SHA256}";
}
EOF

"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml -o "$OUT/base.apk" "$OUT/res.zip" \
  --java "$OUT/gen" --auto-add-overlay
javac -J-Xmx512m -J-XX:ActiveProcessorCount=1 -J-XX:TieredStopAtLevel=1 --release 17 -nowarn -classpath "$JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java')
"$BT/d8" --thread-count 1 --release --min-api 29 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
python3 -c "import zipfile,sys; zipfile.ZipFile(sys.argv[1],'a',zipfile.ZIP_DEFLATED).write(sys.argv[2],'classes.dex')" "$OUT/base.apk" "$OUT/dex/classes.dex"
"$BT/zipalign" -f -p 4 "$OUT/base.apk" "$OUT/aligned.apk"

KS="${KEYSTORE:-$HOME/.android/debug.keystore}"
if [ ! -f "$KS" ]; then
  mkdir -p "$(dirname "$KS")"
  keytool -genkeypair -keystore "$KS" -storepass android -keypass android -alias androiddebugkey \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Android Debug,O=Android,C=US" >/dev/null
fi
"$BT/apksigner" sign --ks "$KS" --ks-pass pass:android --key-pass pass:android \
  --out "$OUT/celaya-reporta.apk" "$OUT/aligned.apk"
echo "APK: $(pwd)/$OUT/celaya-reporta.apk  (nube: ${CLOUD_URL:-sin configurar}; Wi-Fi: https://${LAN_HOST:-?}:8443, cert ${CERT_SHA256:0:12}…)"

if [ "${1:-}" = "install" ]; then
  adb install -r "$OUT/celaya-reporta.apk"
  adb reverse tcp:8081 tcp:8081
  adb shell am start -n mx.gob.celaya.reporta/.MainActivity
fi
