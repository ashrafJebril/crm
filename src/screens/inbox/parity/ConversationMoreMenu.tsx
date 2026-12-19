import { useState, type CSSProperties } from "react";
import { usePermissions, NO_PERMISSION_AR, NO_PERMISSION_EN } from "@/auth/usePermissions";
import { Modal } from "@/components/Modal";
import { IconMore } from "@/icons";
import type { Tx } from "@/lib/tx";
import { Popover } from "../Popover";
import { BlockContactButton } from "./BlockContactButton";
import { CloseConversationDialog } from "./CloseConversationDialog";
import { CollaboratorsPicker } from "./CollaboratorsPicker";
import { RecordOrderDialog, type CreatedOrder } from "./RecordOrderDialog";
import { SnoozeMenu } from "./SnoozeMenu";

export interface ConversationMoreMenuProps {
  conv: {
    id: string;
    contactId: string;
    status: string;
    assigneeId?: string | null;
    snoozedUntil?: string | null;
    closingSummary?: string | null;
  };
  /** The contact is blocked (`contact.blockedAt`). */
  contactBlocked: boolean;
  /** No DB row behind the thread (live FB/IG): every action is off. */
  live: boolean;
  /** Refetch the conversation (list + detail) after a change. */
  onChanged: () => void;
  /** Refetch contacts after block / unblock. */
  onContactChanged: () => void;
  /** An order was recorded (bump the side panel's orders list). */
  onOrderCreated?: (order: CreatedOrder) => void;
  tx: Tx;
}

const ITEM: CSSProperties = { display: "flex", alignItems: "center", gap: 8, width: "100%", justifyContent: "flex-start", textAlign: "start" };

/**
 * respond.io parity: the thread header's ⋯ menu — Snooze, Close, Collaborators,
 * Record order and Block / Unblock contact. Each action is gated on the
 * permission its endpoint enforces (conversations.update / contacts.update).
 */
export function ConversationMoreMenu({ conv, contactBlocked, live, onChanged, onContactChanged, onOrderCreated, tx }: ConversationMoreMenuProps) {
  const { can } = usePermissions();
  const canConv = can("conversations.update") && !live;
  const canContact = can("contacts.update") && !live;
  const noPerm = tx(NO_PERMISSION_EN, NO_PERMISSION_AR);
  const liveTip = tx("Available for WhatsApp and synced threads", "متاح لواتساب والمحادثات المتزامنة");
  const [dialog, setDialog] = useState<null | "close" | "order" | "collab">(null);
  const closed = conv.status === "resolved" || conv.status === "closed";

  return (
    <>
      <Popover
        trigger={<IconMore w={16} />}
        triggerClassName="btn ghost icon"
        ariaLabel={tx("More actions", "إجراءات أخرى")}
        title={tx("More actions", "إجراءات أخرى")}
        // overflow visible: the Snooze submenu opens outside this panel.
        panelStyle={{ minWidth: 230, overflowY: "visible", maxHeight: "none", padding: 6 }}
      >
        {(close) => (
          <div style={{ display: "grid", gap: 2 }}>
            <span title={live ? liveTip : canConv ? undefined : noPerm} style={{ display: "grid" }}>
              <SnoozeMenu
                conversationId={conv.id}
                snoozedUntil={conv.snoozedUntil ?? null}
                disabled={!canConv || closed}
                onChange={() => {
                  close();
                  onChanged();
                }}
              />
            </span>
            <button
              type="button"
              className="btn sm ghost"
              style={ITEM}
              disabled={!canConv || closed}
              title={live ? liveTip : canConv ? undefined : noPerm}
              onClick={() => {
                close();
                setDialog("close");
              }}
            >
              <span aria-hidden>✓</span>
              {tx("Close conversation…", "إغلاق المحادثة…")}
            </button>
            <button
              type="button"
              className="btn sm ghost"
              style={ITEM}
              disabled={live}
              title={live ? liveTip : undefined}
              onClick={() => {
                close();
                setDialog("collab");
              }}
            >
              <span aria-hidden>👥</span>
              {tx("Collaborators…", "المتعاونون…")}
            </button>
            <button
              type="button"
              className="btn sm ghost"
              style={ITEM}
              disabled={!canContact}
              title={live ? liveTip : canContact ? undefined : noPerm}
              onClick={() => {
                close();
                setDialog("order");
              }}
            >
              <span aria-hidden>🧾</span>
              {tx("Record order…", "تسجيل طلب…")}
            </button>
            {!live && (
              <div style={{ borderTop: "1px solid var(--line-soft)", marginTop: 4, paddingTop: 4 }}>
                <BlockContactButton
                  contactId={conv.contactId}
                  blocked={contactBlocked}
                  size="sm"
                  onChange={() => {
                    close();
                    onContactChanged();
                  }}
                />
              </div>
            )}
          </div>
        )}
      </Popover>
      <CloseConversationDialog
        open={dialog === "close"}
        conversationId={conv.id}
        defaultSummary={conv.closingSummary ?? null}
        onClose={() => setDialog(null)}
        onClosed={() => onChanged()}
      />
      {dialog === "order" && canContact && (
        <RecordOrderDialog
          contactId={conv.contactId}
          conversationId={conv.id}
          onCreated={(o) => onOrderCreated?.(o)}
          onClose={() => setDialog(null)}
          tx={tx}
        />
      )}
      {dialog === "collab" && (
        <Modal onClose={() => setDialog(null)} width={420} label={tx("Collaborators", "المتعاونون")}>
          <div style={{ display: "grid", gap: 10 }}>
            <div style={{ fontWeight: 650, fontSize: 15 }}>{tx("Collaborators", "المتعاونون")}</div>
            <div className="muted" style={{ fontSize: 12.5 }}>
              {tx(
                "Collaborators can follow and help on this conversation without it being assigned to them.",
                "يمكن للمتعاونين متابعة هذه المحادثة والمساعدة فيها دون أن تُسند إليهم.",
              )}
            </div>
            <CollaboratorsPicker conversationId={conv.id} assigneeId={conv.assigneeId ?? null} disabled={!canConv} onChange={() => onChanged()} />
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="btn" onClick={() => setDialog(null)}>
                {tx("Done", "تم")}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
