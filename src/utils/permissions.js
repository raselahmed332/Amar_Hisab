// Page-level permission gates.
//
// A page is visible when the user holds ANY of the actions that page exercises;
// the backend still enforces each action independently on every request. These
// lists used to be inline in App.jsx, where they were easy to miss when a new
// page or permission was added.
//
// Pure module: it receives the `can` / `canAny` predicates and the role instead
// of importing React or the session, so the gate matrix can be unit tested.

const USER_PAGE_PERMISSIONS = [
  "ADD_USER",
  "CHANGE_USER_PASSWORD",
  "EDIT_USER",
  "DELETE_USER",
  "MANAGE_USER_PERMISSIONS",
];

const WALLET_PAGE_PERMISSIONS = [
  "ADD_WALLET",
  "EDIT_WALLET",
  "MANAGE_WALLET_STATUS",
];

// Settings hosts the currency/category/account managers. Each manager
// self-gates on its own permission, so the tab is shown to anyone who can
// manage at least one of them (account management reuses the wallet perms).
export const SETTINGS_PAGE_PERMISSIONS = [
  "BACKUP_RESTORE",
  "MANAGE_CATEGORIES",
  "MANAGE_CURRENCIES",
  "MANAGE_ACCOUNTS",
  ...WALLET_PAGE_PERMISSIONS,
];

const SAVINGS_PAGE_PERMISSIONS = [
  "VIEW_SAVINGS",
  "SAVINGS_GROUP",
  "SAVINGS_FIXED",
  "SAVINGS_FLEXIBLE",
  "MANAGE_SAVINGS",
];

// Creating any plan needs the matching SAVINGS_GROUP/FIXED/FLEXIBLE action
// (auto-granted by wallet access) or the MANAGE_SAVINGS grant the backend also
// accepts.
const SAVINGS_CREATE_PERMISSIONS = [
  "SAVINGS_GROUP",
  "SAVINGS_FIXED",
  "SAVINGS_FLEXIBLE",
  "MANAGE_SAVINGS",
];

// Loan creation needs an issuing action (not just view); loan editing needs the
// management grant the backend requires (MANAGE_LOANS is never auto-granted).
export const LOAN_ADD_PERMISSIONS = ["LOAN_GIVE", "LOAN_TAKE", "MANAGE_LOANS"];

const SAVINGS_TYPE_PERMISSIONS = {
  GROUP: "SAVINGS_GROUP",
  FIXED: "SAVINGS_FIXED",
  FLEXIBLE: "SAVINGS_FLEXIBLE",
};

// Build the whole gate set in one place. `can(perm)` and `canAny(perms)` are
// the predicates App.jsx already exposes; `role` is currentUser.role.
export function createPageGates({ can, canAny, role }) {
  const isAdmin = String(role || "").toLowerCase() === "admin";
  const canSavings = isAdmin || canAny(SAVINGS_PAGE_PERMISSIONS);

  return {
    canManageUsers: canAny(USER_PAGE_PERMISSIONS),
    canManageWallets: canAny(WALLET_PAGE_PERMISSIONS),
    canManageSettings: canAny(SETTINGS_PAGE_PERMISSIONS),
    // Loan module: visible to everyone with wallet access (VIEW_LOANS is implied
    // by wallet access); Admins have it via their full effective permission set.
    canLoan: can("VIEW_LOANS"),
    canShopLedger: can("VIEW_SHOP_LEDGER"),
    canSavings,
    canSavingsType: (type) => {
      const perm = SAVINGS_TYPE_PERMISSIONS[type];
      return perm ? can(perm) : canSavings;
    },
    canCreateSavings: canAny(SAVINGS_CREATE_PERMISSIONS),
    canAddLoan: canAny(LOAN_ADD_PERMISSIONS),
    canEditLoan: can("MANAGE_LOANS"),
  };
}
