/** 手柄快捷面板：手柄 / 键盘 / 鼠标都能操作的高频动作面板。 */
import { effect, Scroll, View } from "nsh";
import type { ViewRef } from "nsh";
import { C } from "./types";
import { ActionRow, Footer, Header, Row, SectionTitle, TabBar } from "./ui";
import {
  activeProcesses,
  busy,
  closeDisplayPicker,
  confirmCurrent,
  cursor,
  displayOptions,
  displayPickerCursor,
  displayPickerOpen,
  formatHz,
  gameRows,
  games,
  invoke,
  itemCount,
  initQuick,
  inputMode,
  killCurrent,
  markMouse,
  message,
  openDisplayPicker,
  powerItems,
  powerRows,
  processGroups,
  processRows,
  switchTab,
  tab,
  volume,
  windowRows,
  windows,
} from "./quick_state";

/** 渲染后把当前选中行滚进可视区（nearest 只滚动必要的距离）。 */
effect(() => {
  const current = cursor();
  const activeTab = tab();
  const rows = activeTab === "games" ? gameRows
    : activeTab === "windows" ? windowRows
    : activeTab === "processes" ? processRows
    : powerRows;
  const node = rows[current] ?? null;
  if (node) node.reveal({ vertical: "nearest", horizontal: "nearest", animated: false });
});

function gamesTab() {
  const list = games();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle title="游戏库" count={list.length} />
      {list.length === 0 ? (
        <View style={{ paddingVertical: 48, alignItems: "center" }}>
          <Row
            title="暂无游戏"
            subtitle="在手机 App 添加游戏后按 B 返回重新打开"
            selected={false}
            icon={null}
            onPress={() => {}}
          />
        </View>
      ) : (
        <ScrollList>
          {list.map((game, index) => (
            <Row
              ref={(node: ViewRef | null) => { gameRows[index] = node; }}
              icon={game.icon}
              title={game.name}
              subtitle={game.running ? "运行中 · 确认结束" : "未运行 · 确认启动"}
              selected={tab() === "games" && cursor() === index}
              running={game.running}
              onPress={() => {
                markMouse();
                cursor.set(index);
                if (game.running) void invoke("close", { exe_path: game.exe_path });
                else void invoke("launch", { id: game.id });
              }}
            />
          ))}
        </ScrollList>
      )}
    </View>
  );
}

function windowsTab() {
  const list = windows();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle title="窗口切换" count={list.length} />
      {list.length === 0 ? (
        <View style={{ paddingVertical: 48, alignItems: "center" }}>
          <Row title="没有可切换的窗口" selected={false} icon={null} onPress={() => {}} />
        </View>
      ) : (
        <ScrollList>
          {list.map((window, index) => (
            <Row
              ref={(node: ViewRef | null) => { windowRows[index] = node; }}
              icon={window.icon}
              title={window.title}
              subtitle={window.exe_name || `窗口 #${window.hwnd}`}
              selected={tab() === "windows" && cursor() === index}
              running={window.foreground}
              onPress={() => {
                markMouse();
                cursor.set(index);
                void invoke("switch_window", { hwnd: window.hwnd });
              }}
            />
          ))}
        </ScrollList>
      )}
    </View>
  );
}

function processesTab() {
  const list = activeProcesses();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle title={list.length ? "运行进程" : "运行进程（空）"} count={list.length} />
      {list.length === 0 ? (
        <View style={{ paddingVertical: 48, alignItems: "center" }}>
          <Row title="没有可管理的进程" selected={false} icon={null} onPress={() => {}} />
        </View>
      ) : (
        <ScrollList>
          {processGroups().map((group) => (
            <View>
              <SectionTitle title={group.label} count={group.items.length} />
              {group.items.map((process) => {
                const index = list.indexOf(process);
                return (
                  <Row
                    ref={(node: ViewRef | null) => { processRows[index] = node; }}
                    icon={process.icon}
                    title={process.name}
                    subtitle={`PID ${process.pid}`}
                    selected={tab() === "processes" && cursor() === index}
                    onPress={() => {
                      markMouse();
                      cursor.set(index);
                      void killCurrent();
                    }}
                  />
                );
              })}
            </View>
          ))}
        </ScrollList>
      )}
    </View>
  );
}

/** 管理页：电源、音量与输出通道、显示分辨率、服务修复。 */
function powerTab() {
  const items = powerItems();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <ScrollList>
        {items.map((item, index) => (
          <View>
            {index === 0 || items[index - 1].group !== item.group ? (
              <SectionTitle title={item.group} />
            ) : null}
            <ActionRow
              ref={(node: ViewRef | null) => { powerRows[index] = node; }}
              selected={tab() === "power" && cursor() === index}
              tone={item.danger ? "danger" : "accent"}
              title={item.title}
              detail={item.detail}
              onPress={() => {
                markMouse();
                cursor.set(index);
                void confirmCurrent();
              }}
            />
          </View>
        ))}
      </ScrollList>
    </View>
  );
}

/** 分辨率选择视图：只列服务端收敛后的常用档位，手柄上下选、A 确认、B 返回。 */
function displayPicker() {
  const options = displayOptions();
  const selected = displayPickerCursor();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle title="分辨率与刷新率" count={options.length} />
      {options.length === 0 ? (
        <View style={{ paddingVertical: 36, alignItems: "center" }}>
          <ActionRow
            selected={false}
            title="没有可用模式"
            detail="按 B 返回，或点这里重新读取"
            onPress={() => { void openDisplayPicker(); }}
          />
          <ActionRow
            selected={false}
            title="返回管理页"
            detail="放弃选择分辨率"
            onPress={() => { closeDisplayPicker(); }}
          />
        </View>
      ) : (
        <ScrollList>
          {options.map((option, index) => (
            <ActionRow
              selected={selected === index}
              tone="accent"
              title={`${option.width}×${option.height} @ ${formatHz(option.refresh_millihz)}`}
              detail={option.current ? "当前生效 · 确认保持" : "确认切换到此模式"}
              onPress={() => {
                markMouse();
                displayPickerCursor.set(index);
                void confirmCurrent();
              }}
            />
          ))}
        </ScrollList>
      )}
    </View>
  );
}

/** Scroll 单独封装，保证 flex 高度不被内容撑破。 */
function ScrollList(props: { children: any }) {
  return <Scroll style={{ flex: 1 }}>{props.children}</Scroll>;
}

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
        <Header onClose={() => { markMouse(); void invoke("close_panel"); }} />
        <View style={{ height: 1, backgroundColor: C.border, marginTop: 22 }} />
        <TabBar active={tab()} onSelect={(next) => { markMouse(); switchTab(next); }} />
        <View style={{ flex: 1, minHeight: 0 }}>
          {displayPickerOpen() ? displayPicker() : null}
          {!displayPickerOpen() && tab() === "games" ? gamesTab() : null}
          {!displayPickerOpen() && tab() === "windows" ? windowsTab() : null}
          {!displayPickerOpen() && tab() === "processes" ? processesTab() : null}
          {!displayPickerOpen() && tab() === "power" ? powerTab() : null}
        </View>
        <Footer message={message()} busy={busy()} inputMode={inputMode()} />
      </View>
    </View>
  );
}
