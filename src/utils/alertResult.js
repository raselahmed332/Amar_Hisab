// Show an API result the standard way: its message, as an error when the
// status is ERROR and as a success otherwise. This is the exact
// showAlert(res.message, res.status === "ERROR" ? "error" : "success")
// every caller used to inline; nothing about the message or the tone
// mapping changes.
export function alertResult(showAlert, res) {
  showAlert(res.message, res.status === "ERROR" ? "error" : "success");
}
