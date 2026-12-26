import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { get } from "../../api/client";
import { N } from "../../push/module";
import { queryClient } from "../../query";

/**
 * The unread count lives in exactly one place: this cache entry. The home bell, the
 * More menu, the notifications screen and the app icon all read it, so they can't disagree.
 */
const COUNT_KEY = ["notifications", "count"];
type Count = { unreadCount: number };

/** Read/delete requests still on their way to the server. */
let pending = 0;

const options = {
  queryKey: COUNT_KEY,
  queryFn: async (): Promise<Count> => ({ unreadCount: (await get<Count>("/notifications", { limit: 1 })).unreadCount || 0 }),
  staleTime: 10_000,
};

export function useUnreadCount() {
  return useQuery(options).data?.unreadCount || 0;
}

export function refreshUnread() {
  return queryClient.invalidateQueries({ queryKey: COUNT_KEY });
}

/** Refresh only when the count is old and not already being loaded. */
export function refreshUnreadIfStale() {
  return queryClient.refetchQueries({ queryKey: COUNT_KEY, stale: true }, { cancelRefetch: false });
}

/** Store a count the server just returned (ignored while local changes are still being saved). */
export function setUnreadFromServer(unreadCount: number) {
  if (!pending) queryClient.setQueryData<Count>(COUNT_KEY, { unreadCount });
}

/**
 * Change the count immediately, run the request, then confirm with the server once
 * every pending change is saved (so quick swipes don't make the number jump).
 */
export async function withUnreadChange<T>(change: (current: number) => number, request: () => Promise<T>): Promise<T> {
  pending++;
  try {
    // A count request already in flight would bring back the old number.
    await queryClient.cancelQueries({ queryKey: COUNT_KEY });
    queryClient.setQueryData<Count>(COUNT_KEY, (old) => ({ unreadCount: Math.max(0, change(old?.unreadCount || 0)) }));
    return await request();
  } finally {
    pending--;
    if (!pending) void refreshUnread();
  }
}

/** Mounted once while signed in: keeps the count fresh and mirrors it on the app icon. */
export function useUnreadSync() {
  const { data } = useQuery({ ...options, refetchInterval: 60_000, refetchOnMount: "always" });
  const count = data?.unreadCount;
  useEffect(() => {
    if (count !== undefined) N?.setBadgeCountAsync(count).catch(() => undefined);
  }, [count]);
}
