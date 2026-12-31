// PIN-change validation shared by the profile (self-change) and user-management
// (admin reset) screens.
//
// The subtlety this encodes: the server trims a PIN before hashing it, so the
// "confirm" box must compare normalized values ("1234 " and "1234" are the same
// PIN) and the value sent to the server must be the normalized one. Doing that
// inline in a component is easy to get wrong, so it lives here and is unit
// tested.
import { MIN_PIN_LENGTH, MAX_PIN_LENGTH, normalizePinInput, normalizeExistingPinInput } from "../api.js";

export const PIN_LENGTH_TEXT = `${MIN_PIN_LENGTH}-${MAX_PIN_LENGTH}`;

export const PIN_CHANGE_ERRORS = {
  EMPTY: "empty",
  INVALID_CURRENT: "invalid-current",
  INVALID_NEW: "invalid-new",
  MISMATCH: "mismatch",
};

// Returns { ok: true, currentPin, pin } with the normalized values to send, or
// { ok: false, error } with one of PIN_CHANGE_ERRORS for the caller to turn into
// its own localized message.
export function validatePinChange({ currentPin, newPin, confirmPin }) {
  if (!currentPin || !newPin || !confirmPin) {
    return { ok: false, error: PIN_CHANGE_ERRORS.EMPTY };
  }

  // Current PIN may be a legacy 4-5 char credential; only the NEW pin must
  // satisfy the raised minimum.
  const current = normalizeExistingPinInput(currentPin);
  if (current === null) {
    return { ok: false, error: PIN_CHANGE_ERRORS.INVALID_CURRENT };
  }

  const next = normalizePinInput(newPin);
  if (next === null) {
    return { ok: false, error: PIN_CHANGE_ERRORS.INVALID_NEW };
  }

  if (normalizePinInput(confirmPin) !== next) {
    return { ok: false, error: PIN_CHANGE_ERRORS.MISMATCH };
  }

  return { ok: true, currentPin: current, pin: next };
}
