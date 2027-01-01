/** 手柄快捷面板：顶部品牌头、页签栏、页签内容与底部提示条。 */
import { View } from "nsh";
import { C } from "./types";
import { Footer, Header, TabBar } from "./ui";
import {
  busy,
  displayPickerOpen,
  inputMode,
  invoke,
  markMouse,
  message,
  messageTone,
  tab,
} from "./quick_signals";
import { initQuick, switchTab } from "./quick_state";
import { launching, launchTick } from "./quick_launch";
import { displayPicker, gamesTab, powerTab, processesTab, windowsTab } from "./quick_tabs";

export function QuickPanel() {
  initQuick();
  return (
    <View testID="root" style={{ flex: 1, backgroundColor: C.bg }}>
      <View
        style={{
          flex: 1, paddingTop: 28, paddingBottom: 10,
          paddingLeft: 24, paddingRight: 24,
        }}
      >
        <Header onClose={() => { markMouse(); void invoke("close_panel", null, 1500, false, "关闭面板"); }} />
        <View style={{ height: 1, backgroundColor: C.border, marginTop: 22 }} />
        <TabBar active={tab()} onSelect={(next) => { markMouse(); switchTab(next); }} />
        <View style={{ flex: 1, minHeight: 0 }}>
          {displayPickerOpen() ? displayPicker() : null}
          {!displayPickerOpen() && tab() === "games" ? gamesTab() : null}
          {!displayPickerOpen() && tab() === "windows" ? windowsTab() : null}
          {!displayPickerOpen() && tab() === "processes" ? processesTab() : null}
          {!displayPickerOpen() && tab() === "power" ? powerTab() : null}
        </View>
        <Footer
          message={message()}
          tone={messageTone()}
          busy={busy()}
          inputMode={inputMode()}
          launch={launching()}
          tick={launchTick()}
        />
      </View>
    </View>
  );
}
