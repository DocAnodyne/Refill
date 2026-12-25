import type { CapacitorConfig } from "@capacitor/cli";
 
const config: CapacitorConfig = {
  appId: "app.refill.timer",
  appName: "Refill",
  webDir: "android-www",
  android: {
    allowMixedContent: false,
  },
  server: {
    androidScheme: "https",
  },
};
 
export default config;
