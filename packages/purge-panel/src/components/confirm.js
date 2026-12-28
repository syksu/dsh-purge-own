import { h, react, useCallback, useRef, useState } from "../shared/react.js";
import { useT } from "../shared/locale.js";
import { PurgeModal } from "./modal.js";
import { Btn } from "./primitives.js";

const ConfirmContext = react.createContext(null);

export function ConfirmProvider({ children }) {
  const t = useT();
  const [request, setRequest] = useState(null);
  const current = useRef(null);
  current.current = request;
  const confirm = useCallback((options) => {
    if (!options) return;
    setRequest({ ...options });
  }, []);
  const close = useCallback(() => setRequest(null), []);
  const accept = useCallback(() => {
    const options = current.current;
    setRequest(null);
    try {
      const result = options?.onConfirm?.();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch (error) {
      console.error("[dsh-purge] confirm action failed", error);
    }
  }, []);
  return h(
    ConfirmContext.Provider,
    { value: confirm },
    children,
    request
      ? h(PurgeModal, {
          open: true,
          tone: "warning",
          className: "dshpp-mdl-wide",
          onClose: close,
          title: request.title || t("confirm.title"),
          description: request.description || "",
          closeLabel: t("modal.close"),
          footer: h(
            react.Fragment,
            null,
            h(
              Btn,
              { "data-modal-autofocus": "true", onClick: close },
              request.cancelLabel || t("confirm.cancel"),
            ),
            h(
              Btn,
              {
                kind: request.kind || "primary",
                onClick: accept,
              },
              request.confirmLabel || t("confirm.continue"),
            ),
          ),
        })
      : null,
  );
}

export function useConfirm() {
  const service = react.useContext(ConfirmContext);
  return useCallback(
    (options) => (service ? service(options) : undefined),
    [service],
  );
}
