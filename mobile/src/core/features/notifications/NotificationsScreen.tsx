import { useEffect, useMemo, useRef } from "react";
import { ActivityIndicator, Alert, FlatList, Pressable, Text, View, RefreshControl } from "react-native";
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { router } from "expo-router";
import * as Haptics from "expo-haptics";
import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlarmClock, AtSign, Bell, CheckCheck, ChevronLeft, MailOpen, PhoneCall, Timer, Trash2, UserPlus } from "lucide-react-native";
import { del, get, patch } from "../../api/client";
import { Button, EmptyState, ErrorState, IconButton, ListSkeleton } from "../../ui";
import { toast } from "../../ui/toast";
import { useTheme } from "../../ui/theme";
import { timeAgo } from "../../lib/leadMeta";

function iconFor(type: string) {
  if (type.includes("LEAD")) return { Icon: UserPlus, color: "#4F46E5" };
  if (type.startsWith("FOLLOWUP")) return { Icon: AlarmClock, color: "#D97706" };
  if (type.startsWith("SLA")) return { Icon: Timer, color: "#E11D48" };
  if (type === "MENTION") return { Icon: AtSign, color: "#8B5CF6" };
  if (type === "CALL_LOGGED") return { Icon: PhoneCall, color: "#0EA5E9" };
  return { Icon: Bell, color: "#64748B" };
}

type Page = { notifications: any[]; unreadCount: number; nextCursor: string | null };
type Row = { kind: "header"; key: string; title: string } | { kind: "item"; key: string; n: any };

const LIST_KEY = ["notifications", "list"];
const ACTION_WIDTH = 88;
const PAGE_SIZE = 10;

function tap() {
  Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
}

/**
 * iOS-style swipe row. Swipe left reveals "Read", swipe right reveals "Delete";
 * swiping past the button runs the action. Buttons have a fixed width so the row
 * snaps open cleanly (no spring-back).
 */
function SwipeRow({ n, onRead, onDelete, children }: { n: any; onRead: () => void; onDelete: () => void; children: React.ReactNode }) {
  const ref = useRef<SwipeableMethods>(null);
  const unread = !n.readAt;

  return (
    <ReanimatedSwipeable
      ref={ref}
      friction={1}
      leftThreshold={ACTION_WIDTH / 2}
      rightThreshold={ACTION_WIDTH / 2}
      overshootLeft={false}
      overshootRight={false}
      dragOffsetFromLeft={12}
      dragOffsetFromRight={12}
      containerStyle={{ borderRadius: 16, overflow: "hidden", marginBottom: 8 }}
      renderLeftActions={() => (
        <Pressable
          onPress={onDelete}
          accessibilityLabel="Delete notification"
          style={{ width: ACTION_WIDTH }}
          className="items-center justify-center bg-rose-600"
        >
          <Trash2 size={20} color="#fff" />
          <Text className="mt-1 text-[12px] font-semibold text-white">Delete</Text>
        </Pressable>
      )}
      renderRightActions={
        unread
          ? () => (
              <Pressable
                onPress={() => {
                  onRead();
                  ref.current?.close();
                }}
                accessibilityLabel="Mark as read"
                style={{ width: ACTION_WIDTH }}
                className="items-center justify-center bg-indigo-600"
              >
                <MailOpen size={20} color="#fff" />
                <Text className="mt-1 text-[12px] font-semibold text-white">Read</Text>
              </Pressable>
            )
          : undefined
      }
      onSwipeableWillOpen={(direction) => {
        tap();
        if (direction === SwipeDirection.RIGHT) onDelete();
        else {
          onRead();
          setTimeout(() => ref.current?.close(), 180);
        }
      }}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

function NotificationCard({ n, onPress }: { n: any; onPress: () => void }) {
  const unread = !n.readAt;
  const { Icon, color } = iconFor(String(n.type));
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: unread }}
      className={
        unread
          ? "flex-row gap-3 bg-white p-3.5 active:bg-slate-50 dark:bg-slate-900 dark:active:bg-slate-800"
          : "flex-row gap-3 bg-slate-100 p-3.5 active:bg-slate-200 dark:bg-[#111827] dark:active:bg-slate-800"
      }
    >
      {/* Unread: colored accent bar on the left edge. */}
      {unread ? <View className="absolute bottom-0 left-0 top-0 w-1" style={{ backgroundColor: color }} /> : null}
      <View
        className="h-10 w-10 items-center justify-center rounded-xl"
        style={{ backgroundColor: unread ? `${color}1F` : "rgba(148,163,184,0.18)" }}
      >
        <Icon size={18} color={unread ? color : "#94A3B8"} />
      </View>
      <View className="flex-1">
        <View className="flex-row items-center gap-2">
          <Text
            className={
              unread
                ? "flex-1 text-[14px] font-bold text-slate-900 dark:text-white"
                : "flex-1 text-[14px] font-medium text-slate-500 dark:text-slate-400"
            }
            numberOfLines={1}
          >
            {n.title}
          </Text>
          <Text className={unread ? "text-[11px] font-semibold text-indigo-600 dark:text-indigo-400" : "text-[11px] text-slate-400"}>
            {timeAgo(n.createdAt)}
          </Text>
          {unread ? <View className="h-2.5 w-2.5 rounded-full bg-indigo-600" /> : null}
        </View>
        <Text
          className={
            unread
              ? "mt-0.5 text-[13px] leading-5 text-slate-700 dark:text-slate-200"
              : "mt-0.5 text-[13px] leading-5 text-slate-400 dark:text-slate-500"
          }
          numberOfLines={unread ? 3 : 2}
        >
          {n.message}
        </Text>
      </View>
    </Pressable>
  );
}

export default function NotificationsScreen() {
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: LIST_KEY,
    initialPageParam: "" as string,
    queryFn: ({ pageParam }) => get<Page>("/notifications", { cursor: pageParam || undefined, limit: PAGE_SIZE }),
    getNextPageParam: (last) => last.nextCursor || undefined,
    // Show the cached list instantly, but always refresh it when the screen opens.
    staleTime: 0,
    refetchOnMount: "always",
  });
  const loadMore = () => {
    if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage();
  };
  const items = (q.data?.pages.flatMap((p) => p.notifications) || []).filter((n) => !String(n.type || "").startsWith("SLA"));
  const unread = q.data?.pages[0]?.unreadCount || 0;

  // One source of truth: the bell badge shows the same unread count as this list.
  useEffect(() => {
    if (q.data) qc.setQueryData(["notifications", "count"], (old: any) => ({ ...(old || {}), unreadCount: unread }));
  }, [q.data, unread, qc]);

  // "New" (unread) first, then "Earlier" (read), newest first in each.
  const rows = useMemo<Row[]>(() => {
    const fresh = items.filter((n) => !n.readAt);
    const seen = items.filter((n) => n.readAt);
    const out: Row[] = [];
    if (fresh.length) out.push({ kind: "header", key: "h-new", title: `New · ${fresh.length}` }, ...fresh.map((n) => ({ kind: "item" as const, key: `${n._id}:u`, n })));
    if (seen.length) out.push({ kind: "header", key: "h-earlier", title: "Earlier" }, ...seen.map((n) => ({ kind: "item" as const, key: `${n._id}:r`, n })));
    return out;
  }, [items]);

  /** Update the cached list immediately, then sync with the server. */
  function editCache(fn: (list: any[]) => any[], unreadDelta = 0) {
    qc.setQueryData<InfiniteData<Page>>(LIST_KEY, (old) =>
      old
        ? {
            ...old,
            pages: old.pages.map((p, i) => ({
              ...p,
              notifications: fn(p.notifications),
              unreadCount: i === 0 ? Math.max(0, p.unreadCount + unreadDelta) : p.unreadCount,
            })),
          }
        : old,
    );
  }
  // Refresh the badge counts elsewhere without refetching this list (it is already up to date).
  const syncBadges = () => qc.invalidateQueries({ queryKey: ["notifications"], predicate: (query) => query.queryKey[1] !== "list" });

  function markRead(n: any) {
    if (n.readAt) return;
    editCache((list) => list.map((x) => (x._id === n._id ? { ...x, readAt: new Date().toISOString() } : x)), -1);
    patch(`/notifications/${n._id}/read`)
      .then(syncBadges)
      .catch((e: any) => {
        toast.error("Couldn't mark as read", e?.message);
        q.refetch();
      });
  }

  function remove(n: any) {
    editCache((list) => list.filter((x) => x._id !== n._id), n.readAt ? 0 : -1);
    del(`/notifications/${n._id}`)
      .then(syncBadges)
      .catch((e: any) => {
        toast.error("Couldn't delete notification", e?.message);
        q.refetch();
      });
  }

  function clearAll() {
    Alert.alert("Delete all notifications?", "This removes every notification from this list. It can't be undone.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete all",
        style: "destructive",
        onPress: () => {
          editCache(() => [], -Number.MAX_SAFE_INTEGER);
          del("/notifications/all")
            .then(() => {
              toast.success("Notifications cleared");
              syncBadges();
            })
            .catch((e: any) => {
              toast.error("Couldn't delete notifications", e?.message);
              q.refetch();
            });
        },
      },
    ]);
  }

  function open(n: any) {
    markRead(n);
    if (n.entityType === "Lead" && n.entityId) router.push(`/leads/${n.entityId}`);
  }

  async function readAll() {
    editCache((list) => list.map((x) => (x.readAt ? x : { ...x, readAt: new Date().toISOString() })), -Number.MAX_SAFE_INTEGER);
    await patch("/notifications/read-all").catch((e: any) => toast.error("Couldn't mark all as read", e?.message));
    qc.invalidateQueries({ queryKey: ["notifications"] });
  }

  return (
    <View className="flex-1 bg-slate-50 dark:bg-[#0B1120]" style={{ paddingTop: insets.top + 8 }}>
      <View className="flex-row items-center gap-1 px-2 pb-2">
        <IconButton icon={<ChevronLeft size={26} color={c.text} />} label="Back" onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} />
        <Text className="flex-1 text-xl font-bold text-slate-900 dark:text-white">Notifications</Text>
        {unread ? <Button title="Read all" variant="ghost" size="sm" icon={<CheckCheck size={16} color="#4F46E5" />} onPress={readAll} /> : null}
        {items.length ? <IconButton icon={<Trash2 size={20} color="#E11D48" />} label="Delete all notifications" onPress={clearAll} /> : null}
      </View>
      {q.isLoading ? (
        <View className="px-4"><ListSkeleton /></View>
      ) : q.error && !items.length ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        // FlatList (not FlashList): rows hold swipe state, and recycled rows would
        // inherit another notification's open/closed position.
        <FlatList
          data={rows}
          keyExtractor={(r) => r.key}
          initialNumToRender={PAGE_SIZE + 2}
          windowSize={7}
          removeClippedSubviews={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 124 }}
          refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} tintColor={c.brand} />}
          onEndReachedThreshold={0.4}
          onEndReached={loadMore}
          ListFooterComponent={
            !items.length ? undefined : q.isFetchingNextPage ? (
              <View className="flex-row items-center justify-center gap-2 py-4">
                <ActivityIndicator size="small" color={c.brand} />
                <Text className="text-[13px] text-slate-500">Loading more…</Text>
              </View>
            ) : q.hasNextPage ? (
              <Pressable onPress={loadMore} accessibilityRole="button" className="my-2 items-center rounded-xl border border-slate-200 bg-white py-3 active:bg-slate-50 dark:border-slate-800 dark:bg-slate-900">
                <Text className="text-[13px] font-semibold text-indigo-600 dark:text-indigo-400">See more</Text>
              </Pressable>
            ) : (
              <Text className="py-4 text-center text-[12px] text-slate-400">No more notifications</Text>
            )
          }
          ListHeaderComponent={items.length ? <Text className="mb-1 text-center text-[11px] text-slate-400">Swipe left to mark read · swipe right to delete</Text> : undefined}
          ListEmptyComponent={<EmptyState title="You're all caught up" message="New leads, reminders and mentions will show up here." icon={<Bell size={28} color={c.faint} />} />}
          renderItem={({ item: r }) =>
            r.kind === "header" ? (
              <Text className="mb-2 mt-3 px-1 text-[12px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">{r.title}</Text>
            ) : (
              <SwipeRow n={r.n} onRead={() => markRead(r.n)} onDelete={() => remove(r.n)}>
                <NotificationCard n={r.n} onPress={() => open(r.n)} />
              </SwipeRow>
            )
          }
        />
      )}
    </View>
  );
}
