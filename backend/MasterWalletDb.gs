// Master/Wallet spreadsheet access for Amar Hisab V2 (standalone)
var V2_MASTER_PROP = 'MASTER_SPREADSHEET_ID';
var V2_ROOT_FOLDER_PROP = 'ROOT_FOLDER_ID';
var V2_ARCHIVE_FOLDER_PROP = 'ARCHIVE_FOLDER_ID';

function v2Config_() {
  var p = PropertiesService.getScriptProperties();
  return {
    masterSpreadsheetId: String(p.getProperty(V2_MASTER_PROP) || '').trim(),
    rootFolderId: String(p.getProperty(V2_ROOT_FOLDER_PROP) || '').trim(),
    archiveFolderId: String(p.getProperty(V2_ARCHIVE_FOLDER_PROP) || '').trim(),
  };
}

function masterSpreadsheet_() {
  if (typeof _masterSpreadsheet !== 'undefined' && _masterSpreadsheet) return _masterSpreadsheet;
  var id = v2Config_().masterSpreadsheetId;
  if (!id) throw new Error('MASTER_SPREADSHEET_ID is not set in Apps Script Script Properties.');
  _masterSpreadsheet = SpreadsheetApp.openById(id);
  return _masterSpreadsheet;
}
var _masterSpreadsheet = null;

function getWalletSpreadsheet_(walletOrId) {
  var wallet = (walletOrId && typeof walletOrId === 'object') ? walletOrId : getWalletById_(String(walletOrId || ''));
  // Accept a resolved-side object ({wallet: {...}, walletId: 'W001'}) as well as
  // a bare wallet row: unwrap it, and if the object carries only a wallet ID
  // (no SpreadsheetID), resolve the registry row instead of throwing
  // "spreadsheet ID missing for undefined".
  if (wallet && wallet.wallet && typeof wallet.wallet === 'object') wallet = wallet.wallet;
  if (wallet && !String(wallet.SpreadsheetID || wallet.spreadsheetId || '').trim()) {
    var lookupId = String(wallet.WalletID || wallet.walletId || wallet.walletID || '').trim();
    if (lookupId) wallet = getWalletById_(lookupId);
  }
  if (!wallet) throw new Error('Wallet not found.');
  var ssId = String(wallet.SpreadsheetID || wallet.spreadsheetId || '').trim();
  if (!ssId) throw new Error('Wallet spreadsheet ID missing for ' + wallet.WalletID);
  var cacheKey = 'wss:' + ssId;
  if (_walletSpreadsheetCache[cacheKey]) return _walletSpreadsheetCache[cacheKey];
  var ss = SpreadsheetApp.openById(ssId);
  _walletSpreadsheetCache[cacheKey] = ss;
  return ss;
}
var _walletSpreadsheetCache = {};

function getWalletSheet_(walletOrId, name, headerRow) {
  var ss = getWalletSpreadsheet_(walletOrId);
  var sheet = ss.getSheetByName(name);
  if (!sheet) {
    sheet = ss.insertSheet(name);
    if (headerRow && headerRow.length) sheet.appendRow(headerRow);
  }
  return sheet;
}

function ensureFolder_(name, parentId) {
  var parent = parentId ? DriveApp.getFolderById(parentId) : DriveApp.getRootFolder();
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
