// Runs before the first paint (classic script in <head>): native-shell flag and saved theme, without a flash.
// Kept as a file, not inline, so the Content-Security-Policy can forbid every inline script.
if (/CelayaReportaAndroid/.test(navigator.userAgent)) document.documentElement.classList.add("native-shell");
try {
  const t = JSON.parse(localStorage.getItem("cr:theme") || "null");
  if (t === "light" || t === "dark") document.documentElement.dataset.theme = t;
} catch {}
