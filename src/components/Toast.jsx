import { Icon } from "../ui/Icon.jsx";
import { createContext, useCallback, useContext, useRef, useState } from "react";

const ToastContext = createContext(null);

export function useToast() {
  return useContext(ToastContext);
}

const DURATION = 4500;

// Every toast kind shares one in-app surface so success/error/warning/info all
// read the same way. The colour and icon are the only differences.
const TOAST_META = {
  success: { bg: "var(--ah-success)", icon: "circle-check" },
  error: { bg: "var(--ah-danger)", icon: "circle-alert" },
  warning: { bg: "var(--ah-warning)", icon: "triangle-alert" },
  info: { bg: "var(--ah-info)", icon: "info" },
};

export function ToastProvider({ children }) {
  const [toasts, setToasts] = useState([]);
  const idRef = useRef(0);

  const dismiss = useCallback((id) => {
    setToasts((list) => list.filter((t) => t.id !== id));
  }, []);

  const show = useCallback(
    (msg, type = "error") => {
      const id = ++idRef.current;
      setToasts((list) => [...list, { id, msg, type }]);
      setTimeout(() => dismiss(id), DURATION);
    },
    [dismiss],
  );

  show.success = (msg) => show(msg, "success");
  show.error = (msg) => show(msg, "error");
  show.warning = (msg) => show(msg, "warning");
  show.info = (msg) => show(msg, "info");

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div className="fixed top-[calc(4.5rem+env(safe-area-inset-top,0px))] inset-x-0 z-[100] flex flex-col items-center gap-2 px-4 pointer-events-none">
        {toasts.map((t) => {
          const meta = TOAST_META[t.type] || TOAST_META.error;
          return (
            <button
              key={t.id}
              onClick={() => dismiss(t.id)}
              className="pointer-events-auto flex items-center gap-2.5 rounded-xl px-4 py-3 text-xs font-semibold shadow-lg max-w-sm w-full sm:w-auto"
              style={{
                background: meta.bg,
                color: "#fff",
                animation: "toastIn .25s ease-out",
              }}
            >
              <Icon name={meta.icon} className="text-sm shrink-0" />
              <span className="text-left leading-snug">{t.msg}</span>
            </button>
          );
        })}
      </div>
    </ToastContext.Provider>
  );
}
