import { useState } from "react";
import { Icon } from "../ui/Icon.jsx";
import { api } from "../api.js";
import { todayStr } from "../utils/dates.js";
import {
  encryptBackup,
  decryptBackup,
  isEncryptedBackup,
  MIN_BACKUP_PASSPHRASE_LENGTH,
} from "../utils/backupCrypto.js";
import { Button, PageHeader, SectionCard } from "../ui/index.jsx";
import Popup from "../components/Popup.jsx";
import { useConfirm } from "../components/ConfirmDialog.jsx";
import { canRestoreMaster, canRemapSpreadsheet, buildRestoreBackup } from "../utils/backupRestore.js";

function downloadJson(filename, value) {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function BackupRestoreView({ currentUser, showAlert, onImport, can, onCancel }) {
  const confirm = useConfirm();
  const [downloading, setDownloading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [passphrase, setPassphrase] = useState("");
  const [passphraseConfirm, setPassphraseConfirm] = useState("");
  const [encryptOpen, setEncryptOpen] = useState(false);
  const [pendingEnvelope, setPendingEnvelope] = useState(null);
  const [restorePassphrase, setRestorePassphrase] = useState("");
  const [decrypting, setDecrypting] = useState(false);
  // Master restore opt-in: Admin-only, default unchecked, reset per preview.
  const [restoreMasterChecked, setRestoreMasterChecked] = useState(false);
  const [remapChecked, setRemapChecked] = useState(false);

  const fetchBackup = async () => {
    const res = await api.getBackupData(currentUser.username);
    if (!res || res.status === "ERROR") {
      throw new Error((res && res.message) || "Backup download failed.");
    }
    const backup = { ...res };
    delete backup.status;
    delete backup.message;
    return backup;
  };

  const handleEncryptedBackup = async () => {
    if (downloading) return;
    if (passphrase.length < MIN_BACKUP_PASSPHRASE_LENGTH) {
      showAlert(`Passphrase must be at least ${MIN_BACKUP_PASSPHRASE_LENGTH} characters.`, "error");
      return;
    }
    if (passphrase !== passphraseConfirm) {
      showAlert("Passphrase and confirmation do not match.", "error");
      return;
    }
    setDownloading(true);
    try {
      const backup = await fetchBackup();
      const envelope = await encryptBackup(backup, passphrase);
      downloadJson(`amar_hisab_v2_backup_encrypted_${todayStr()}.json`, envelope);
      setPassphrase("");
      setPassphraseConfirm("");
      setEncryptOpen(false);
      showAlert("Encrypted backup downloaded. Keep the passphrase safe — it cannot be recovered.", "success");
    } catch (err) {
      showAlert(err?.message || "Backup download failed. Please try again.", "error");
    } finally {
      setDownloading(false);
    }
  };

  const handlePlainBackup = async () => {
    if (downloading) return;
    const ok = await confirm({
      title: "Download UNENCRYPTED backup?",
      message:
        "A plain backup contains all transactions and, for Admin exports, PIN hashes and spreadsheet IDs. Anyone who gets this file can read everything. Prefer the encrypted backup.",
      confirmLabel: "Download plain anyway",
      danger: true,
    });
    if (!ok) return;
    setDownloading(true);
    try {
      const backup = await fetchBackup();
      downloadJson(`amar_hisab_v2_backup_${todayStr()}.json`, backup);
      showAlert("Unencrypted backup downloaded. Keep this file secure.", "success");
    } catch (err) {
      showAlert(err?.message || "Backup download failed. Please try again.", "error");
    } finally {
      setDownloading(false);
    }
  };

  const showPreview = (parsed) => {
    setRestoreMasterChecked(false);
    setRemapChecked(false);
    if (!parsed || parsed.version !== "2.0-v2" || parsed.model !== "master+per-wallet") {
      setPreview(null);
      showAlert("Invalid V2 backup manifest. Expected version 2.0-v2 and model master+per-wallet.", "error");
      return;
    }
    setPreview(parsed);
  };

  // Selecting a file only opens a read-only preview. Nothing is overwritten
  // until the Admin explicitly reviews the manifest and clicks Confirm Restore.
  const handleImport = (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const parsed = JSON.parse(e.target.result);
        if (isEncryptedBackup(parsed)) {
          setPendingEnvelope(parsed);
          setRestorePassphrase("");
          setPreview(null);
          return;
        }
        showPreview(parsed);
      } catch (error) {
        setPreview(null);
        showAlert("Invalid JSON backup file.", "error");
      }
    };
    reader.readAsText(file);
  };

  const handleDecrypt = async () => {
    if (!pendingEnvelope || decrypting) return;
    setDecrypting(true);
    try {
      const parsed = await decryptBackup(pendingEnvelope, restorePassphrase);
      setPendingEnvelope(null);
      setRestorePassphrase("");
      showPreview(parsed);
    } catch (err) {
      showAlert(err?.message || "Could not decrypt backup.", "error");
    } finally {
      setDecrypting(false);
    }
  };

  const masterRestoreOffered = canRestoreMaster(currentUser, preview);

  const confirmRestore = async () => {
    if (!preview) return;
    if (restoreMasterChecked && masterRestoreOffered) {
      const ok = await confirm({
        title: "মাস্টার ডেটাও রিস্টোর করবেন?",
        message:
          "সতর্কতা: মাস্টার রিস্টোরে ব্যবহারকারী, অনুমতি ও ওয়ালেট তালিকাসহ পুরো মাস্টার স্প্রেডশিট এই ফাইলের ডেটা দিয়ে বদলে যাবে। বর্তমান মাস্টার ডেটার নতুন ব্যাকআপ আছে তো?",
        confirmLabel: "হ্যাঁ, মাস্টারসহ রিস্টোর করুন",
        danger: true,
      });
      if (!ok) return;
    }
    if (remapChecked && canRemapSpreadsheet(currentUser)) {
      const ok = await confirm({
        title: "নতুন Drive setup-এ remap করে রিস্টোর করবেন?",
        message:
          "সতর্কতা: ব্যাকআপের পুরোনো SpreadsheetID বাদ দিয়ে, একই WalletID-র বর্তমান (নতুন) ওয়ালেট স্প্রেডশিটে ডেটা রিস্টোর হবে। WalletID ও currency মিলতে হবে; না মিললে রিস্টোর বন্ধ থাকবে। বর্তমান ডেটার নতুন ব্যাকআপ আছে তো?",
        confirmLabel: "হ্যাঁ, remap করে রিস্টোর করুন",
        danger: true,
      });
      if (!ok) return;
    }
    // Strips any restoreMaster/remap flag smuggled in the file; Admin opt-in only.
    const backup = buildRestoreBackup(preview, currentUser, restoreMasterChecked, remapChecked);
    setPreview(null);
    setRestoreMasterChecked(false);
    setRemapChecked(false);
    onImport(backup);
  };

  const allowed = can("BACKUP_RESTORE");
  const scopeIds = Array.isArray(preview?.scopeWalletIds) ? preview.scopeWalletIds : [];
  const txCount = Array.isArray(preview?.transactions) ? preview.transactions.length : 0;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Backup & Restore"
        subtitle="V2 master + per-wallet backup manifest"
        icon="cloud-download"
        onBack={onCancel}
      />

      <SectionCard title="Data Backup" icon="database" bodyClassName="p-4 space-y-3">
        <p className="text-xs text-ink-3">
          V2 stores data in a master spreadsheet and separate wallet spreadsheets. Download creates a V2 backup manifest (JSON)
          for the wallets/data you are allowed to access. Encrypted backup (passphrase) is recommended; a plain file contains
          everything in readable form.
        </p>

        {allowed ? (
          <>
            <Button block icon="lock" onClick={() => setEncryptOpen(true)} disabled={downloading}>
              Download Encrypted Backup
            </Button>
            <Button block variant="secondary" icon={downloading ? "loader-circle animate-spin" : "download"} onClick={handlePlainBackup} disabled={downloading}>
              {downloading ? "Downloading..." : "Download Plain JSON (not recommended)"}
            </Button>
          </>
        ) : (
          <p className="text-[13px] text-ink-3">You do not have permission to download backups.</p>
        )}

        {allowed ? (
          <label className="btn btn-secondary btn-block cursor-pointer">
            <Icon name="upload" /> Select Backup File for Preview
            <input type="file" accept="application/json,.json" onChange={handleImport} className="hidden" />
          </label>
        ) : (
          <p className="text-[13px] text-ink-3">You do not have permission to restore backups.</p>
        )}
      </SectionCard>

      <Popup open={encryptOpen} onClose={() => { if (!downloading) setEncryptOpen(false); }} title="Encrypt backup" maxWidth="max-w-sm">
        <div className="space-y-3">
          <p className="text-[13px] text-ink-3">
            The backup is encrypted with AES-256-GCM using this passphrase. You will need the same passphrase to restore.
            It cannot be recovered if lost.
          </p>
          <div>
            <label className="label" htmlFor="backup-pass">Passphrase (min {MIN_BACKUP_PASSPHRASE_LENGTH} characters)</label>
            <input id="backup-pass" type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} className="input" />
          </div>
          <div>
            <label className="label" htmlFor="backup-pass2">Confirm passphrase</label>
            <input id="backup-pass2" type="password" autoComplete="new-password" value={passphraseConfirm} onChange={(e) => setPassphraseConfirm(e.target.value)} className="input" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-secondary" disabled={downloading} onClick={() => setEncryptOpen(false)}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={downloading} onClick={handleEncryptedBackup}>
              {downloading ? <Icon name="loader-circle" /> : <Icon name="lock" />} Encrypt &amp; Download
            </button>
          </div>
        </div>
      </Popup>

      <Popup open={!!pendingEnvelope} onClose={() => { if (!decrypting) setPendingEnvelope(null); }} title="Encrypted backup" maxWidth="max-w-sm">
        <div className="space-y-3">
          <p className="text-[13px] text-ink-3">Enter the passphrase used when this backup was created.</p>
          <div>
            <label className="label" htmlFor="restore-pass">Passphrase</label>
            <input id="restore-pass" type="password" autoComplete="current-password" value={restorePassphrase} onChange={(e) => setRestorePassphrase(e.target.value)} className="input" />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button type="button" className="btn btn-secondary" disabled={decrypting} onClick={() => setPendingEnvelope(null)}>Cancel</button>
            <button type="button" className="btn btn-primary" disabled={decrypting || !restorePassphrase} onClick={handleDecrypt}>
              {decrypting ? <Icon name="loader-circle" /> : <Icon name="lock" />} Decrypt &amp; Preview
            </button>
          </div>
        </div>
      </Popup>

      {preview && (
        <SectionCard title="Restore Preview (no data written yet)" icon="triangle-alert" bodyClassName="p-4 space-y-2">
          <p className="text-xs text-ink-2">Review this manifest before confirming. Restore overwrites the scoped wallet sheets listed below.</p>
          <div className="text-xs text-ink-3 space-y-1">
            <div>Version: <strong>{preview.version}</strong> · Model: <strong>{preview.model}</strong></div>
            <div>Export: {preview.exportDate || "unknown"} by {preview.exportedBy || "unknown"} · Type: {preview.backupType || "unspecified"}</div>
            <div>Scoped wallets: <strong>{scopeIds.length}</strong> ({scopeIds.join(", ") || "none"}) · Transactions: <strong>{txCount}</strong></div>
            <div>Master control-plane snapshot: <strong>{preview.masterBackup ? "included" : "not included"}</strong></div>
            {preview.preview && (
              <div>
                Contents: <strong>{preview.preview.wallets ?? scopeIds.length}</strong> wallets ·{" "}
                <strong>{preview.preview.transactions ?? txCount}</strong> transactions ·{" "}
                <strong>{preview.preview.loans ?? 0}</strong> loans ·{" "}
                <strong>{preview.preview.savingsPlans ?? preview.preview.savings ?? 0}</strong> savings plans ·{" "}
                <strong>{preview.preview.shopLedgers ?? preview.preview.shops ?? 0}</strong> shops ·{" "}
                <strong>{preview.preview.accounts ?? 0}</strong> accounts
              </div>
            )}
            {preview.complete === false && (
              <div className="text-warning">
                Incomplete export — some sections could not be read
                {preview.sectionStatus ? ` (${Object.entries(preview.sectionStatus).filter(([, v]) => v !== "complete" && v !== true).map(([k]) => k).join(", ") || "see export errors"})` : ""}.
                Restoring incomplete sections will be refused.
              </div>
            )}
            {Array.isArray(preview.missingWalletSpreadsheets) && preview.missingWalletSpreadsheets.length > 0 && (
              <div className="text-warning">Incomplete export — missing wallet spreadsheets: {preview.missingWalletSpreadsheets.join(", ")}</div>
            )}
          </div>
          {masterRestoreOffered && (
            <label className="flex items-start gap-2 rounded-xl border border-[var(--ah-danger)] bg-[var(--ah-danger-soft)] p-3 cursor-pointer">
              <input
                type="checkbox"
                checked={restoreMasterChecked}
                onChange={(e) => setRestoreMasterChecked(e.target.checked)}
                className="mt-0.5 shrink-0"
              />
              <span className="text-[13px] text-ink-2">
                <strong className="text-danger">মাস্টার ডেটাও রিস্টোর করুন (শুধু Admin)</strong>
                <br />
                সতর্কতা: চালু করলে ব্যবহারকারী, PIN হ্যাশ, অনুমতি ও ওয়ালেট তালিকাসহ পুরো মাস্টার
                স্প্রেডশিট বদলে যাবে। বন্ধ থাকলে শুধু ওয়ালেটের ডেটা রিস্টোর হবে।
              </span>
            </label>
          )}
          {canRemapSpreadsheet(currentUser) && (
            <label className="flex items-start gap-2 rounded-xl border border-[var(--ah-warning)] bg-[var(--ah-warning-soft)] p-3 cursor-pointer">
              <input type="checkbox" checked={remapChecked} onChange={(e) => setRemapChecked(e.target.checked)} className="mt-0.5 shrink-0" />
              <span className="text-[13px] text-ink-2">
                <strong>নতুন Drive setup — Spreadsheet remap (শুধু Admin)</strong>
                <br />
                শুধু তখনই চালু করুন যখন এই ব্যাকআপ অন্য/নতুন Drive setup থেকে এসেছে এবং
                SpreadsheetID মিলছে না (TARGET_MISMATCH)। একই WalletID-র বর্তমান ওয়ালেট
                স্প্রেডশিটে ডেটা যাবে; WalletID/currency না মিললে রিস্টোর হবে না।
              </span>
            </label>
          )}
          <div className="flex gap-2 pt-1">
            <Button icon="rotate-ccw" onClick={confirmRestore}>Confirm Restore</Button>
            <Button variant="secondary" onClick={() => { setPreview(null); setRestoreMasterChecked(false); setRemapChecked(false); }}>Cancel</Button>
          </div>
        </SectionCard>
      )}

      <div className="card card-warning p-3 flex items-start gap-2">
        <Icon name="triangle-alert" className="mt-0.5 text-warning" />
        <span className="text-[13px] text-ink-2">
          V2 restore is scoped and safety-checked: the manifest must match this V2 master+per-wallet target and only wallets in your access scope are restored.
          Master control-plane sheets are not overwritten unless an Admin explicitly restores a complete master snapshot. Keep a fresh backup before restoring.
        </span>
      </div>
    </div>
  );
}
