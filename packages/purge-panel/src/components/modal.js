// DSH-style dialog structure, adapted under the dshpp prefix (no Harness client imports).
import * as rd from "react-dom";
import { h, useEffect, useRef } from "../shared/react.js";

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]';

function CloseIcon() {
  return h(
    "svg",
    { viewBox: "0 0 16 16", width: 14, height: 14, "aria-hidden": "true", focusable: "false" },
    h("path", {
      d: "M3.5 3.5l9 9M12.5 3.5l-9 9",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.5,
      strokeLinecap: "round",
    }),
  );
}

function WarningIcon() {
  return h(
    "svg",
    { viewBox: "0 0 18 18", width: 18, height: 18, "aria-hidden": "true", focusable: "false" },
    h("path", {
      d: "M9 2.2 16.2 15H1.8L9 2.2Z M9 6.4v4.3 M9 12.9v.3",
      fill: "none",
      stroke: "currentColor",
      strokeWidth: 1.4,
      strokeLinecap: "round",
      strokeLinejoin: "round",
    }),
  );
}

export function PurgeModal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  tone,
  closeLabel = "Close",
  className = "",
  contentClassName = "",
  busy = false,
}) {
  const dialog = useRef(null);
  const closeRef = useRef(onClose);
  const busyRef = useRef(busy);
  closeRef.current = onClose;
  busyRef.current = busy;

  useEffect(() => {
    if (
      !open ||
      typeof document === "undefined" ||
      typeof document.addEventListener !== "function"
    )
      return undefined;
    const previous = document.activeElement;
    const node = dialog.current;
    if (node) {
      const initial =
        node.querySelector("[data-modal-autofocus]") ||
        node.querySelector(FOCUSABLE) ||
        node;
      try {
        initial.focus({ preventScroll: true });
      } catch {
        if (typeof initial.focus === "function") initial.focus();
      }
    }
    const keydown = (event) => {
      if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.key === "Escape") {
        event.preventDefault();
        if (!event.repeat && !busyRef.current) closeRef.current?.();
        return;
      }
      if (event.key !== "Tab" || !node) return;
      const items = Array.from(node.querySelectorAll(FOCUSABLE)).filter(
        (item) => !item.closest("[inert], [hidden]"),
      );
      if (!items.length) {
        event.preventDefault();
        try {
          node.focus();
        } catch {}
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !node.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (active === last || !node.contains(active))) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      if (previous && typeof previous.focus === "function" && previous.isConnected) {
        try {
          previous.focus({ preventScroll: true });
        } catch {}
      }
    };
  }, [open]);

  if (!open) return null;

  const node = h(
    "div",
    { className: "dshpp-mdl-root", role: "presentation" },
    h("div", {
      className: "dshpp-mdl-mask",
      "aria-hidden": "true",
      onClick: () => {
        if (!busyRef.current) closeRef.current?.();
      },
    }),
    h(
      "div",
      {
        ref: dialog,
        tabIndex: -1,
        className:
          "dshpp-mdl-dialog" +
          (tone === "warning" ? " is-warning" : "") +
          (className ? " " + className : ""),
        role: "dialog",
        "aria-modal": "true",
        "aria-label": title,
      },
      h(
        "div",
        { className: "dshpp-mdl-content" + (contentClassName ? " " + contentClassName : "") },
        h(
          "div",
          { className: "dshpp-mdl-header" },
          h(
            "h2",
            { className: "dshpp-mdl-title" },
            tone === "warning" ? h(WarningIcon) : null,
            title,
          ),
          h(
            "button",
            {
              type: "button",
              className: "dshpp-mdl-close",
              "aria-label": closeLabel,
              disabled: busy,
              onClick: () => {
                if (!busyRef.current) closeRef.current?.();
              },
            },
            h(CloseIcon),
          ),
        ),
        description !== undefined && description !== ""
          ? h("p", { className: "dshpp-mdl-description" }, description)
          : null,
        children !== undefined ? h("div", { className: "dshpp-mdl-body" }, children) : null,
      ),
      footer !== undefined ? h("div", { className: "dshpp-mdl-footer" }, footer) : null,
    ),
  );

  try {
    if (
      rd &&
      typeof rd.createPortal === "function" &&
      typeof document !== "undefined" &&
      document.body
    ) {
      return rd.createPortal(node, document.body);
    }
  } catch {
    /* host may not expose react-dom */
  }
  return node;
}
