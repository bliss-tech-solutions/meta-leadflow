import { Image } from "expo-image";
import { useTheme } from "./theme";

const DARK_WORDMARK = require("../../../assets/tbs-logo.png");
const LIGHT_WORDMARK = require("../../../assets/tbs-logo-light.png");

/**
 * "Developed by TBS" wordmark with a transparent background: black lettering on light
 * screens, white lettering in dark mode (the yellow brand marks stay the same).
 */
export function TbsLogo({ width = 120 }: { width?: number }) {
  const { isDark } = useTheme();
  return (
    <Image
      source={isDark ? LIGHT_WORDMARK : DARK_WORDMARK}
      style={{ width, height: Math.round(width / 3) }}
      contentFit="contain"
      accessibilityLabel="Developed by TBS"
    />
  );
}
