"use client";
import { useEffect, useId, useState } from "react";
export function ScanField({ label, value, setValue }: { label: string; value: string; setValue: (v: string) => void }) {
  const [camera, setCamera] = useState(false);
  const [error, setError] = useState("");
  const scannerId = useId().replace(/:/g, "");
  useEffect(() => {
    if (!camera) return;
    let active = true;
    let scanner: import("html5-qrcode").Html5QrcodeScanner | undefined;
    void import("html5-qrcode").then(({ Html5QrcodeScanner }) => {
      if (!active) return;
      scanner = new Html5QrcodeScanner(scannerId, { fps: 8, qrbox: { width: 200, height: 200 } }, false);
      scanner.render(code => { setValue(code); setCamera(false); }, () => {});
    }).catch(() => { if (active) setError("Camera could not start. Type the code instead."); });
    return () => { active = false; void scanner?.clear().catch(() => {}); };
  }, [camera, scannerId, setValue]);
  return (
    <div className="min-w-0 space-y-1">
      <label className="block text-sm">{label}<input className="form-input" value={value} onChange={e => setValue(e.target.value)} required maxLength={200} autoComplete="off" /></label>
      <button type="button" className="text-xs font-bold underline" onClick={() => {
        if (typeof navigator.mediaDevices?.getUserMedia !== "function") { setError("Camera access needs a secure connection. Type the code instead."); return; }
        setError(""); setCamera(!camera);
      }}>{camera ? "Close camera" : "Scan with camera"}</button>
      {camera ? <div id={scannerId} className="max-w-sm overflow-hidden" /> : null}
      {error ? <p role="alert" className="text-xs text-rose-700">{error}</p> : null}
    </div>
  );
}
