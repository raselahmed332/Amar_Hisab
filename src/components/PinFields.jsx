import { MIN_PIN_LENGTH, MAX_PIN_LENGTH } from "../api.js";

// The three password inputs of the profile "change PIN" sheet. They share one
// class string and their placeholders are built from the same credential policy
// constants the server enforces, so the copy can never drift from the limit.
const INPUT_CLASS =
  "w-full border border-[var(--ah-border-strong)] rounded-xl px-3 py-2 text-xs focus:ring-[var(--ah-brand-ring)] bg-[var(--ah-surface)] text-ink";

export default function PinFields({
  currentPin,
  newPin,
  confirmPin,
  onCurrentPinChange,
  onNewPinChange,
  onConfirmPinChange,
}) {
  return (
    <>
      <input
        type="password"
        value={currentPin}
        onChange={(e) => onCurrentPinChange(e.target.value)}
        placeholder="Current PIN / Password"
        className={INPUT_CLASS}
      />
      <input
        type="password"
        value={newPin}
        onChange={(e) => onNewPinChange(e.target.value)}
        placeholder={
          "New PIN / Password (min " + MIN_PIN_LENGTH + ", max " + MAX_PIN_LENGTH + " characters)"
        }
        className={INPUT_CLASS}
      />
      <input
        type="password"
        value={confirmPin}
        onChange={(e) => onConfirmPinChange(e.target.value)}
        placeholder="Confirm New PIN / Password"
        className={INPUT_CLASS}
      />
    </>
  );
}
