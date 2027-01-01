import Select from "./Select.jsx";

// Wallet picker: the shared Select with one "Name (Currency)" option per
// wallet, replacing the option map every form used to hand-roll.
//
// The differences between screens are props, preserved exactly:
// - `placeholder` renders the empty-value option with that label; omit it
//   where the screen had no placeholder option at all.
// - `emptyPlaceholder` renders the empty-value option only when there are
//   no wallets (the reports screen's "no wallet access" state).
// - `stringValue` stringifies the WalletID, as the profile/settings
//   screens did; other screens keep the raw ID value.
// Any other props (e.g. required) pass through to Select untouched.
export default function WalletSelect({
  wallets,
  value,
  onChange,
  placeholder,
  emptyPlaceholder,
  stringValue = false,
  ...rest
}) {
  const list = wallets || [];
  return (
    <Select value={value} onChange={onChange} {...rest}>
      {placeholder !== undefined ? <option value="">{placeholder}</option> : null}
      {emptyPlaceholder !== undefined && list.length === 0 ? (
        <option value="">{emptyPlaceholder}</option>
      ) : null}
      {list.map((w) => (
        <option key={w.WalletID} value={stringValue ? String(w.WalletID) : w.WalletID}>
          {w.WalletName} ({w.Currency})
        </option>
      ))}
    </Select>
  );
}
