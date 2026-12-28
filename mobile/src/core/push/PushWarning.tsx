import { Linking, Pressable, Text, View } from "react-native";
import { BellOff } from "lucide-react-native";
import { registerForPush, usePushStatus } from "./push";

/**
 * Shown on the home screens when this phone cannot receive notifications, with the
 * one tap that fixes it: open the phone settings, or try registering again.
 */
export function PushWarning() {
  const { status, error } = usePushStatus();
  if (status !== "denied" && status !== "error") return null;
  const denied = status === "denied";

  const fix = () => {
    if (denied) return void Linking.openSettings();
    registerForPush().catch((e: any) => usePushStatus.setState({ status: "error", error: e?.message }));
  };

  return (
    <Pressable
      onPress={fix}
      accessibilityRole="button"
      className="mb-3 flex-row items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900 dark:bg-amber-950"
    >
      <BellOff size={20} color="#D97706" />
      <View className="flex-1">
        <Text className="text-sm font-semibold text-amber-900 dark:text-amber-200">
          {denied ? "Notifications are off on this phone" : "This phone can't receive notifications"}
        </Text>
        <Text className="mt-0.5 text-xs text-amber-800 dark:text-amber-300">
          {denied ? "You will miss new leads and reminders. Tap to turn them on." : `${error || "Registration failed"} Tap to try again.`}
        </Text>
      </View>
    </Pressable>
  );
}
