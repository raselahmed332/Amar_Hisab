// Amar Hisab V2 - standalone backend config
function appConfig_() {
  var p = PropertiesService.getScriptProperties();
  return {
    masterSpreadsheetId: String(p.getProperty('MASTER_SPREADSHEET_ID') || '').trim(),
    rootFolderId: String(p.getProperty('ROOT_FOLDER_ID') || '').trim(),
    archiveFolderId: String(p.getProperty('ARCHIVE_FOLDER_ID') || '').trim(),
    appName: 'Amar Hisab V2'
  };
}
function requireMasterSpreadsheetId_() {
  var id = appConfig_().masterSpreadsheetId;
  if (!id) throw new Error('MASTER_SPREADSHEET_ID is not configured in Script Properties.');
  return id;
}

