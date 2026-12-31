// Web-only file helpers (V2).
export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(blob, filename);
}

export async function shareOrDownloadPdf({ filename, blob, title }) {
  const file = new File([blob], filename, { type: 'application/pdf' });
  if (navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
    try {
      await navigator.share({ title: title || filename, files: [file] });
      return { shared: true };
    } catch (e) {
      // fall through to download if user cancelled or share unsupported
      if (e && e.name === 'AbortError') return { shared: false, cancelled: true };
    }
  }
  downloadBlob(blob, filename);
  return { shared: false };
}

export async function shareBlob(filename, blob, title) {
  return shareOrDownloadPdf({ filename, blob, title });
}

export function isNative() { return false; }

