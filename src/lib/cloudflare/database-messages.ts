/** DATABASE_ERRORS are about a lost database, and finding it again. */
export const DATABASE_ERRORS = {
  CLOUDFLARE_DATABASE_LOST: [
    409,
    "The Wazoo database was deleted or emptied in Cloudflare. Restore it there, under any name, then connect Cloudflare again. A deleted one can be restored within 7 days after it was deleted. If you start empty instead, you give up its worlds for good.",
  ],
  CLOUDFLARE_LOOK_NEEDED: [
    409,
    "Connect Cloudflare again first, so that Wazoo can look for the old database once more. Then start empty within 15 minutes.",
  ],
  CLOUDFLARE_DATABASE_UNCLEAR: [
    409,
    "Several databases in this Cloudflare account are copies of the Wazoo database, and Wazoo can't tell which one to use. Nothing was changed. Leave only the right one there, then connect again.",
  ],
  CLOUDFLARE_TOO_MANY_DATABASES: [
    409,
    "Too many databases in this Cloudflare account have a name like the Wazoo database, so Wazoo did not look through them. Nothing was changed. Remove those that you don't need, then connect again.",
  ],
} as const;
