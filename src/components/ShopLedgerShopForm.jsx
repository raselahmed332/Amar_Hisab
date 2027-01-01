import { useState } from "react";
import WalletSelect from "./WalletSelect.jsx";
import { Icon } from "../ui/Icon.jsx";
import { AmountInput, Button, Field, Input, SubmitButton } from "../ui/index.jsx";
import { parseOpeningBalanceCents } from "../utils/money.js";
import { createClientId } from "../utils/ids.js";
import { WALLET_REQUIRED_MESSAGE } from "../utils/validation.js";

function requestId() {
  return createClientId("shop-");
}

export default function ShopLedgerShopForm({ wallets, shop, busy, onCancel, onSave }) {
  const [name, setName] = useState(shop?.Name || "");
  const [address, setAddress] = useState(shop?.Address || "");
  const [mobile, setMobile] = useState(shop?.Mobile || "");
  const [walletId, setWalletId] = useState(shop?.WalletID || "");
  const [openingBalance, setOpeningBalance] = useState(shop ? String(shop.OpeningBalance ?? 0) : "0");
  const [error, setError] = useState("");

  const save = (event) => {
    event.preventDefault();
    setError("");
    if (!name.trim()) return setError("দোকানের নাম লিখুন।");
    if (!address.trim()) return setError("দোকানের ঠিকানা লিখুন।");
    if (!shop && !walletId) return setError(WALLET_REQUIRED_MESSAGE);
    if (parseOpeningBalanceCents(openingBalance) === null) {
      return setError("শুরুর বাকি শূন্য বা সর্বোচ্চ দুই দশমিকসহ বৈধ অঋণাত্মক সংখ্যা দিন।");
    }
    onSave({
      name: name.trim(),
      address: address.trim(),
      mobile: mobile.trim(),
      walletId,
      openingBalance: openingBalance.trim() || "0",
      requestId: requestId(),
    });
  };

  const currency = wallets.find((wallet) => String(wallet.WalletID) === String(walletId))?.Currency || shop?.Currency || "";

  return (
    <form className="space-y-3" onSubmit={save}>
      <Field as="label" className="block" labelAs="span" label="দোকানের নাম">
        <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
      </Field>
      <Field as="label" className="block" labelAs="span" label={(
        <span className="inline-flex items-center gap-1">
          <Icon name="map-pin" />
          ঠিকানা
        </span>
      )}>
        <Input value={address} onChange={(event) => setAddress(event.target.value)} maxLength={200} required />
      </Field>
      <Field as="label" className="block" labelAs="span" label={(
        <span className="inline-flex items-center gap-1">
          <Icon name="phone" />
          মোবাইল (ঐচ্ছিক)
        </span>
      )}>
        <Input type="tel" value={mobile} onChange={(event) => setMobile(event.target.value)} maxLength={30} />
      </Field>
      {!shop ? (
        <Field as="label" className="block" labelAs="span" label="Linked Wallet">
          <WalletSelect wallets={wallets} value={walletId} onChange={setWalletId} placeholder="Wallet নির্বাচন করুন" />
        </Field>
      ) : (
        <div className="text-xs text-ink-3">
          Wallet: {shop.WalletName} ({shop.Currency}) — তৈরি করার পর পরিবর্তন করা যাবে।
        </div>
      )}
      {!shop ? (
        <Field as="label" className="block" labelAs="span" label={<>শুরুর বাকি ({currency})</>}>
          <AmountInput currency={currency} min="0" className="input  " value={openingBalance} onChange={(event) => setOpeningBalance(event.target.value)} />
          <span className="hint">এটি আগের বাকি; নতুন বাজার খরচ হিসেবে গণনা হবে না।</span>
        </Field>
      ) : null}
      {error ? <div className="err">{error}</div> : null}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>বাতিল</Button>
        <SubmitButton type="submit" busy={busy} busyLabel="সংরক্ষণ হচ্ছে..." icon={null} disabled={busy} className="btn btn-primary">সংরক্ষণ</SubmitButton>
      </div>
    </form>
  );
}
