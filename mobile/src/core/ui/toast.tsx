import { useEffect } from "react";
import { Pressable, Text, View } from "react-native";
import Animated, { Easing, FadeOutUp, LinearTransition, SlideInUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Haptics from "expo-haptics";
import { create } from "zustand";
import { AlertTriangle, BellRing, CheckCircle2, XCircle } from "lucide-react-native";

type Tone = "info" | "success" | "warn" | "error";
type ToastItem = { id: number; tone: Tone; title: string; message?: string; onPress?: () => void };

const useToasts = create<{ items: ToastItem[]; push: (t: Omit<ToastItem, "id">) => void; dismiss: (id: number) => void }>((set) => ({
  items: [],
  push: (t) => {
    const id = Date.now() + Math.random();
    set((s) => ({ items: [...s.items, { ...t, id }].slice(-3) }));
    setTimeout(() => set((s) => ({ items: s.items.filter((x) => x.id !== id) })), t.tone === "error" ? 6000 : 4000);
  },
  dismiss: (id) => set((s) => ({ items: s.items.filter((x) => x.id !== id) })),
}));

function haptic(tone: Tone) {
  const type =
    tone === "success" ? Haptics.NotificationFeedbackType.Success : tone === "error" ? Haptics.NotificationFeedbackType.Error : Haptics.NotificationFeedbackType.Warning;
  Haptics.notificationAsync(type).catch(() => undefined);
}

export const toast = {
  info: (title: string, message?: string, onPress?: () => void) => useToasts.getState().push({ tone: "info", title, message, onPress }),
  success: (title: string, message?: string) => {
    haptic("success");
    useToasts.getState().push({ tone: "success", title, message });
  },
  warn: (title: string, message?: string) => {
    haptic("warn");
    useToasts.getState().push({ tone: "warn", title, message });
  },
  error: (title: string, message?: string) => {
    haptic("error");
    useToasts.getState().push({ tone: "error", title, message });
  },
};

const ICON = { info: BellRing, success: CheckCircle2, warn: AlertTriangle, error: XCircle };
const ACCENT = { info: "#4F46E5", success: "#16A34A", warn: "#D97706", error: "#E11D48" };
const LABEL = { info: "LeadFlow", success: "Done", warn: "Attention", error: "Error" };

// iOS-style banner motion: a smooth ease-out slide, no spring/bounce.
const ENTER = SlideInUp.duration(320).easing(Easing.out(Easing.cubic));
const EXIT = FadeOutUp.duration(200).easing(Easing.in(Easing.quad));
const MOVE = LinearTransition.duration(220).easing(Easing.out(Easing.quad));

/** Mounted once at the root of each app. */
export function Toaster() {
  const items = useToasts((s) => s.items);
  const dismiss = useToasts((s) => s.dismiss);
  const insets = useSafeAreaInsets();
  useEffect(() => undefined, []);

  return (
    <View pointerEvents="box-none" style={{ position: "absolute", top: insets.top + 8, left: 12, right: 12, zIndex: 1000 }}>
      {items.map((t) => {
        const Icon = ICON[t.tone];
        return (
          <Animated.View key={t.id} entering={ENTER} exiting={EXIT} layout={MOVE}>
            <Pressable
              accessibilityRole="alert"
              onPress={() => {
                dismiss(t.id);
                t.onPress?.();
              }}
              style={{ shadowColor: "#0F172A", shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 6 }, elevation: 6 }}
              className="mb-2 flex-row items-center gap-3 rounded-[22px] border border-slate-200/70 bg-white/95 px-3.5 py-3 active:opacity-90 dark:border-slate-700/70 dark:bg-slate-800/95"
            >
              <View className="h-10 w-10 items-center justify-center rounded-[11px]" style={{ backgroundColor: ACCENT[t.tone] }}>
                <Icon size={20} color="#fff" />
              </View>
              <View className="flex-1">
                <View className="flex-row items-center">
                  <Text className="flex-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">{LABEL[t.tone]}</Text>
                  <Text className="text-[11px] text-slate-400">now</Text>
                </View>
                <Text className="mt-0.5 text-[15px] font-semibold text-slate-900 dark:text-white" numberOfLines={1}>
                  {t.title}
                </Text>
                {t.message ? (
                  <Text className="text-[13px] leading-[18px] text-slate-600 dark:text-slate-300" numberOfLines={2}>
                    {t.message}
                  </Text>
                ) : null}
              </View>
            </Pressable>
          </Animated.View>
        );
      })}
    </View>
  );
}
