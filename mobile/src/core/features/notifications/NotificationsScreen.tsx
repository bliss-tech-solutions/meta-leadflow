import { useRef } from "react";
import { Alert, Pressable, Text, View, RefreshControl } from "react-native";
import ReanimatedSwipeable, { SwipeDirection, type SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { router } from "expo-router";
import { FlashList } from "@shopify/flash-list";
import { useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AlarmClock, AtSign, Bell, Check, CheckCheck, PhoneCall, Timer, Trash2, UserPlus } from "lucide-react-native";
import { del, get, patch } from "../../api/client";
import { toast } from "../../ui/toast";
import { Button, EmptyState, ErrorState, IconButton, ListSkeleton, cx } from "../../ui";
import { useTheme } from "../../ui/theme";
import { timeAgo } from "../../lib/leadMeta";
import { ChevronLeft } from "lucide-react-native";

function iconFor(type: string) {
  if (type.includes("LEAD")) return { Icon: UserPlus, color: "#4F46E5" };
  if (type.startsWith("FOLLOWUP")) return { Icon: AlarmClock, color: "#D97706" };
  if (type.startsWith("SLA")) return { Icon: Timer, color: "#E11D48" };
  if (type === "MENTION") return { Icon: AtSign, color: "#8B5CF6" };
  if (type === "CALL_LOGGED") return { Icon: PhoneCall, color: "#0EA5E9" };
  return { Icon: Bell, color: "#64748B" };
}

type Page = { notifications: any[]; unreadCount: number; nextCursor: string | null };
const LIST_KEY = ["notifications", "list"];

/** Swipe left = mark read, swipe right = delete. */
function SwipeRow({ n, onRead, onDelete, children }: { n: any; onRead: () => void; onDelete: () => void; children: React.ReactNode }) {
  const ref = useRef<SwipeableMethods>(null);
  return (
    <ReanimatedSwipeable
      ref={ref}
      friction={1.6}
      leftThreshold={70}
      rightThreshold={70}
      overshootLeft={false}
      overshootRight={false}
      containerStyle={{ marginBottom: 8, borderRadius: 16, overflow: "hidden" }}
      // Shown when swiping right: delete.
      renderLeftActions={() => (
        <View className="flex-1 flex-row items-center rounded-2xl bg-rose-600 px-5">
          <Trash2 size={20} color="#fff" />
          <Text className="ml-2 font-semibold text-white">Delete</Text>
        </View>
      )}
      // Shown when swiping left: mark read (nothing to do if already read).
      renderRightActions={
        n.readAt
          ? undefined
          : () => (
              <View className="flex-1 flex-row items-center justify-end rounded-2xl bg-emerald-600 px-5">
                <Text className="mr-2 font-semibold text-white">Mark read</Text>
                <Check size={20} color="#fff" />
              </View>
            )
      }
      onSwipeableOpen={(direction) => {
        if (direction === SwipeDirection.RIGHT) onDelete();
        else {
          onRead();
          ref.current?.close();
        }
      }}
    >
      {children}
    </ReanimatedSwipeable>
  );
}

export default function NotificationsScreen() {
  const insets = useSafeAreaInsets();
  const { c } = useTheme();
  const qc = useQueryClient();
  const q = useInfiniteQuery({
    queryKey: ["notifications", "list"],
    initialPageParam: "" as string,
    queryFn: ({ pageParam }) => get<{ notifications: any[]; unreadCount: number; nextCursor: string | null }>("/notifications", { cursor: pageParam || undefined, limit: 30 }),
    getNextPageParam: (last) => last.nextCursor || undefined,
  });
  const items = (q.data?.pages.flatMap((p) => p.notifications) || []).filter(
    (n) => !String(n.type || "").startsWith("SLA"),
  );
  const unread = q.data?.pages[0]?.unreadCount || 0;

  async function open(n: any) {
    if (!n.readAt) {
      patch(`/notifications/${n._id}/read`).then(() => qc.invalidateQueries({ queryKey: ["notifications"] })).catch(() => undefined);
    }
    if (n.entityType === "Lead" && n.entityId) router.push(`/leads/${n.entityId}`);
  }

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
  const refresh = () => qc.invalidateQueries({ queryKey: ["notifications"] });

  function markRead(n: any) {
    if (n.readAt) return;
    editCache((list) => list.map((x) => (x._id === n._id ? { ...x, readAt: new Date().toISOString() } : x)), -1);
    patch(`/notifications/${n._id}/read`).catch(() => toast.error("Couldn't mark as read")).finally(refresh);
  }

  function remove(n: any) {
    editCache((list) => list.filter((x) => x._id !== n._id), n.readAt ? 0 : -1);
    del(`/notifications/${n._id}`).catch(() => toast.error("Couldn't delete notification")).finally(refresh);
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
            .then(() => toast.success("Notifications cleared"))
            .catch(() => toast.error("Couldn't delete notifications"))
            .finally(refresh);
        },
      },
    ]);
  }

  async function readAll() {
    await patch("/notifications/read-all").catch(() => undefined);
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
        <FlashList
          data={items}
          keyExtractor={(n) => n._id}
          contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: insets.bottom + 124 }}
          refreshControl={<RefreshControl refreshing={q.isRefetching && !q.isFetchingNextPage} onRefresh={() => void q.refetch()} tintColor={c.brand} />}
          onEndReached={() => q.hasNextPage && !q.isFetchingNextPage && q.fetchNextPage()}
          ListHeaderComponent={items.length ? <Text className="mb-2 text-center text-[11px] text-slate-400">Swipe left to mark read · swipe right to delete</Text> : null}
          ListEmptyComponent={<EmptyState title="You're all caught up" message="New leads, reminders and mentions will show up here." icon={<Bell size={28} color={c.faint} />} />}
          renderItem={({ item: n }) => {
            const { Icon, color } = iconFor(String(n.type));
            return (
              <SwipeRow n={n} onRead={() => markRead(n)} onDelete={() => remove(n)}>
              <Pressable onPress={() => open(n)} accessibilityRole="button" className={cx("flex-row gap-3 rounded-2xl border p-3.5 active:opacity-80", n.readAt ? "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900" : "border-brand-200 bg-brand-50 dark:border-brand-900 dark:bg-[#1E1B4B]")}>
                <View className="h-10 w-10 items-center justify-center rounded-xl" style={{ backgroundColor: `${color}1A` }}>
                  <Icon size={18} color={color} />
                </View>
                <View className="flex-1">
                  <View className="flex-row items-center gap-2">
                    <Text className="flex-1 text-[14px] font-semibold text-slate-900 dark:text-white" numberOfLines={1}>{n.title}</Text>
                    <Text className="text-[11px] text-slate-400">{timeAgo(n.createdAt)}</Text>
                  </View>
                  <Text className="mt-0.5 text-[13px] leading-5 text-slate-600 dark:text-slate-300" numberOfLines={3}>{n.message}</Text>
                </View>
                {!n.readAt ? <View className="mt-1.5 h-2 w-2 rounded-full bg-brand-600" /> : null}
              </Pressable>
              </SwipeRow>
            );
          }}
        />
      )}
    </View>
  );
}
