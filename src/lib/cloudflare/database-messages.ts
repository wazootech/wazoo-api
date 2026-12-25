/** DATABASE_ERRORS are about a lost database, and finding it again. */
export const DATABASE_ERRORS = {
  CLOUDFLARE_DATABASE_LOST: [
    409,
    "The Wazoo database was deleted or emptied in Cloudflare. Restore it there, under any name, then connect Cloudflare again. A deleted one can be restored within 7 days after it was deleted. If you start empty instead, you give up its worlds for good.",
  ],
  CLOUDFLARE_DATABASE_UNREACHABLE: [
    502,
    "The Wazoo Worker in Cloudflare answers, but its database does not. It was probably deleted. A deleted one can be restored in Cloudflare within 7 days after it was deleted. If nobody deleted it, check again in a few minutes.",
  ],
  CLOUDFLARE_LOOK_NEEDED: [
    409,
    "Connect Cloudflare again first, so that Wazoo can look for the old database once more. Then start empty within 15 minutes.",
  ],
  CLOUDFLARE_DATABASE_UNCLEAR: [
    409,
    "The Wazoo database is gone or empty. This Cloudflare account has a copy of it, but Wazoo doesn't use a copy, because it can be older. Nothing was changed. Restore the original database, then connect Cloudflare again. If you can't, contact Wazoo before you delete the copy.",
  ],
  CLOUDFLARE_TOO_MANY_DATABASES: [
    409,
    "Too many databases in this Cloudflare account have a name like the Wazoo database, so Wazoo did not look through them. Nothing was changed. Remove those that you don't need, but none that may hold your worlds. Then connect again.",
  ],
} as const;
