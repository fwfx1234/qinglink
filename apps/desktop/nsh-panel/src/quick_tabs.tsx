/**
 * 手柄快捷面板的页签渲染：游戏 / 窗口 / 进程 / 管理 + 分辨率选择视图。
 * 只做展示与事件绑定；状态与动作在 quick_state.ts / quick_launch.ts / quick_signals.ts。
 */
import { effect, List, Scroll, View } from "nsh";
import type { ListRef, ViewRef } from "nsh";
import { ActionRow, LoadingBlock, Row, SectionTitle } from "./ui";
import {
  cursor,
  displayOptions,
  displayPickerCursor,
  displayPickerOpen,
  games,
  gamesLoaded,
  invoke,
  markMouse,
  processesLoading,
  tab,
  windows,
  windowsLoading,
} from "./quick_signals";
import {
  activeProcesses,
  closeDisplayPicker,
  confirmCurrent,
  formatHz,
  gameRows,
  killCurrent,
  openDisplayPicker,
  powerItems,
  powerRows,
  processListModel,
  windowRows,
} from "./quick_state";
import { launchedId, launching, launchTick, startLaunch } from "./quick_launch";

/** 非进程页的选中项滚动：保留按行 ref 的 nearest 行为。 */
effect(() => {
  const current = cursor();
  const active = tab();
  // 列表数据重建后 ref 会指向新节点，这里一并跟踪让选中项重新露出来。
  games();
  windows();
  powerItems();
  if (active === "processes" || displayPickerOpen()) return;
  const rows = active === "games" ? gameRows
    : active === "windows" ? windowRows
    : powerRows;
  const node = rows[current] ?? null;
  if (node) node.reveal({ vertical: "nearest", horizontal: "nearest", animated: false });
});

/** 进程页虚拟列表：只渲染视口附近的行；用可见范围判断是否需要滚动到选中项。 */
let processList: ListRef | null = null;
let visibleFirst = 0;
let visibleLast = -1;

function noteProcessViewable(info: {
  viewableItems: { index: number; isViewable: boolean }[];
}): void {
  let first = Number.MAX_SAFE_INTEGER;
  let last = -1;
  for (const token of info.viewableItems) {
    if (!token.isViewable) continue;
    if (token.index < first) first = token.index;
    if (token.index > last) last = token.index;
  }
  if (last >= 0) {
    visibleFirst = first;
    visibleLast = last;
  }
}

effect(() => {
  const current = cursor();
  if (tab() !== "processes" || displayPickerOpen()) {
    visibleLast = -1;
    return;
  }
  const flat = processListModel().findIndex(
    (row) => !row.header && row.cursorIndex === current,
  );
  if (flat < 0 || visibleLast < 0 || !processList) return;
  if (flat < visibleFirst) {
    processList.scrollToIndex({ index: flat, animated: false, viewPosition: 0 });
  } else if (flat > visibleLast) {
    processList.scrollToIndex({ index: flat, animated: false, viewPosition: 1 });
  }
});

function gamesTab() {
  const list = games();
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle title="游戏库" count={list.length} />
      {list.length === 0 ? (
        gamesLoaded() ? (
          <View style={{ paddingVertical: 48, alignItems: "center" }}>
            <Row
              title="暂无游戏"
              subtitle="在手机 App 添加游戏后按 B 返回重新打开"
              selected={false}
              icon={null}
              onPress={() => {}}
            />
          </View>
        ) : <LoadingBlock label="正在读取游戏列表…" />
      ) : (
        <ScrollList>
          {list.map((game, index) => (
            <Row
              ref={(node: ViewRef | null) => { gameRows[index] = node; }}
              icon={game.icon}
              title={game.name}
              subtitle={launching()?.id === game.id
                ? `${launching()?.phase === "steam" ? "Steam 启动中" : "启动中"}… 已等待 ${Math.max(0, Math.floor((launchTick() - (launching()?.startedAt ?? 0)) / 1000))} 秒`
                : launchedId() === game.id
                  ? "已启动 · 即将进入游戏"
                  : game.running ? "运行中 · 确认结束" : "未运行 · 确认启动"}
              selected={tab() === "games" && cursor() === index}
              running={game.running || launchedId() === game.id}
              busy={launching()?.id === game.id}
              onPress={() => {
                markMouse();
                cursor.set(index);
                if (game.running) {
                  void invoke("close", { exe_path: game.exe_path }, 10000, false, "结束游戏");
                } else {
                  startLaunch(game);
                }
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
        windowsLoading() ? <LoadingBlock label="正在读取窗口列表…" /> : (
          <View style={{ paddingVertical: 48, alignItems: "center" }}>
            <Row title="没有可切换的窗口" selected={false} icon={null} onPress={() => {}} />
          </View>
        )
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
                void invoke("switch_window", { hwnd: window.hwnd }, 6000, false, "切换窗口");
              }}
            />
          ))}
        </ScrollList>
      )}
    </View>
  );
}

function processesTab() {
  // 不在这里读取任何列表信号：模板只构建一次，数据/加载态都通过 List 的属性响应式更新，
  // 这样刷新进程列表不会重建虚拟列表、丢失滚动位置。
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <SectionTitle
        title={activeProcesses().length ? "运行进程" : "运行进程（空）"}
        count={activeProcesses().length}
      />
      {activeProcesses().length === 0 ? (
        processesLoading()
          ? <LoadingBlock label="正在读取进程列表…" />
          : (
            <View style={{ paddingVertical: 48, alignItems: "center" }}>
              <Row title="没有可管理的进程" selected={false} icon={null} onPress={() => {}} />
            </View>
          )
      ) : null}
      <List
        style={{ flex: 1, minHeight: 0 }}
        each={processListModel()}
        estimatedItemSize={68}
        keyExtractor={(row) => row.key}
        ref={(node: ListRef) => { processList = node; }}
        onViewableItemsChange={noteProcessViewable}
        children={(item) => (
          <View>
            {item().header ? (
              <SectionTitle title={item().label} count={item().count} />
            ) : (
              <Row
                icon={item().process?.icon}
                title={item().process?.name ?? ""}
                subtitle={`PID ${item().process?.pid ?? 0}`}
                selected={tab() === "processes" && cursor() === item().cursorIndex}
                onPress={() => {
                  markMouse();
                  cursor.set(item().cursorIndex);
                  void killCurrent();
                }}
              />
            )}
          </View>
        )}
      />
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

export { displayPicker, gamesTab, powerTab, processesTab, windowsTab };
