import { canDecryptField } from "./fieldEncryption";

export const NOTIFICATION_SECRETS = ["smtpPass", "telegramToken", "graphClientSecret"] as const;
export type NotificationSecret = (typeof NOTIFICATION_SECRETS)[number];

// The secrets this server's field-encryption key can't read - normally
// because the database was restored without the key file it was used with.
export function unreadableSecrets(cfg: Record<NotificationSecret, string | null>): NotificationSecret[] {
  return NOTIFICATION_SECRETS.filter((field) => !canDecryptField(cfg[field]));
}
