/** 管理窗口「应用与游戏」页：列表、图标、搜索、添加与右侧详情操作。 */
import { List, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  action,
  addApp,
  addName,
  addPath,
  appIcons,
  appKind,
  apps,
  draft,
  error,
  iconCandidates,
  listItems,
  loadIconCandidates,
  refresh,
  search,
  selectedId,
  selectApp,
  setAppKind,
  snapshot,
  startAdminLaunch,
} from "./admin_state";
import { ADMIN_C as C } from "./types";
import { AppGlyph, Badge, Button, Card, EmptyBlock, ErrorBanner, inputStyle, LoadState, RowActions } from "./admin_ui";

function kindTab(props: { kind: "game" | "app"; label: string; count: string }) {
  const active = appKind() === props.kind;
  return (
    <View
      onPress={() => setAppKind(props.kind)}
      style={{
        flexDirection: "row", alignItems: "center", gap: 7,
        paddingVertical: 8, paddingHorizontal: 16, borderRadius: 10,
        backgroundColor: active ? C.accent : C.card,
        borderWidth: 1, borderColor: active ? C.accent : C.border,
      }}
    >
      <Text style={{ color: active ? "#ffffff" : C.textSoft, fontSize: 13, fontWeight: "bold" }}>{props.label}</Text>
      <Text style={{ color: active ? C.accentSoft : C.faint, fontSize: 11 }}>{props.count}</Text>
    </View>
  );
}

function AppRow(props: { item: any; icon?: string; selected: boolean; onPress: () => void }) {
  const item = props.item;
  return (
    <View
      onPress={props.onPress}
      style={{
        flexDirection: "row", alignItems: "center",
        paddingVertical: 10, paddingHorizontal: 12, marginBottom: 8, borderRadius: 11,
        backgroundColor: props.selected ? C.cardActive : C.card,
        borderWidth: 1,
        borderColor: props.selected ? C.borderActive : C.border,
      }}
    >
      <AppGlyph icon={props.icon} name={item.name || item.id} size={42} selected={props.selected} />
      <View style={{ flex: 1, marginLeft: 12 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text style={{ color: C.text, fontSize: 15, fontWeight: "600" }}>{item.name || item.id}</Text>
          {item.hidden ? <Badge label="已隐藏" tone="muted" /> : null}
          {item.favorite ? <Badge label="常用" tone="gold" /> : null}
          {item.pinned ? <Badge label="置顶" tone="accent" /> : null}
          {item.user_added ? <Badge label="手动添加" tone="success" /> : null}
        </View>
        <Text style={{ color: C.faint, fontSize: 11, marginTop: 3 }}>{item.exe_path || item.id}</Text>
      </View>
    </View>
  );
}

function DetailMeta(props: { label: string; value: string }) {
  return (
    <View style={{ marginBottom: 8 }}>
      <Text style={{ color: C.faint, fontSize: 11 }}>{props.label}</Text>
      <Text style={{ color: C.textSoft, fontSize: 12, marginTop: 2 }}>{props.value || "—"}</Text>
    </View>
  );
}

function appDetail(props: { item: any; icon?: string }) {
  const item = props.item;
  if (!item) {
    return (
      <Card title="条目详情">
        <EmptyBlock title="从左侧选择一个条目" detail="可在此重命名、切换状态与更换图标" />
      </Card>
    );
  }
  const id = item.id;
  const candidates = iconCandidates();
  return (
    <View>
      <Card>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 13 }}>
          <AppGlyph icon={props.icon} name={item.name || id} size={56} selected />
          <View style={{ flex: 1 }}>
            <Text style={{ color: C.text, fontSize: 17, fontWeight: "bold" }}>{item.name || id}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5, marginTop: 6 }}>
              <Badge label={item.category === "game" ? "游戏" : "应用"} tone="accent" />
              {item.hidden ? <Badge label="已隐藏" tone="muted" /> : null}
              {item.favorite ? <Badge label="常用" tone="gold" /> : null}
              {item.pinned ? <Badge label="置顶" tone="accent" /> : null}
              {item.has_icon ? <Badge label="有图标" tone="success" /> : <Badge label="无图标" tone="muted" />}
            </View>
          </View>
        </View>
        <View style={{ height: 1, backgroundColor: C.border, marginVertical: 13 }} />
        <DetailMeta label="可执行文件" value={item.exe_path} />
        <DetailMeta label="条目 ID" value={item.id} />
        <DetailMeta label="来源" value={item.source} />
        {item.icon_source ? <DetailMeta label="图标来源" value={item.icon_source} /> : null}
      </Card>

      <Card title="名称与状态">
        <Input
          value={draft()}
          placeholder="新名称（留空恢复原名）"
          onChange={(event: { value: string }) => draft.update(() => event.value)}
          style={{ ...inputStyle, marginBottom: 9 }}
        />
        <RowActions>
          <Button label="保存名称" kind="primary" onPress={() => { void action("rename", { id, value: draft() }); }} />
          <Button
            label={item.hidden ? "恢复显示" : "隐藏条目"}
            onPress={() => { void action("hidden", { id, enabled: !item.hidden }); }}
          />
          <Button
            label={item.favorite ? "移出常用" : "加入常用"}
            onPress={() => { void action("favorite", { id, enabled: !item.favorite }); }}
          />
          <Button
            label={item.pinned ? "取消置顶" : "置顶首页"}
            onPress={() => { void action("pinned", { id, enabled: !item.pinned }); }}
          />
        </RowActions>
      </Card>

      <Card title="图标" subtitle="与手机端使用同一份服务端图标；支持 png / jpg / bmp / ico">
        <RowActions style={{ marginBottom: 10 }}>
          <Button
            label="刷新图标"
            kind="primary"
            onPress={() => { void action("refresh_icon", { id, value: "" }); }}
          />
          <Button label="查找候选图标" onPress={() => { void loadIconCandidates(); }} />
        </RowActions>
        {candidates.length > 0 ? (
          <View>
            <Text style={{ color: C.muted, fontSize: 12, marginBottom: 6 }}>点击候选文件设为该条目的图标：</Text>
            {candidates.map((candidate) => (
              <View
                onPress={() => { void action("refresh_icon", { id, value: candidate.path }); }}
                style={{
                  paddingVertical: 8, paddingHorizontal: 10, marginBottom: 6, borderRadius: 8,
                  backgroundColor: C.surfaceAlt, borderWidth: 1, borderColor: C.border,
                }}
              >
                <Text style={{ color: C.text, fontSize: 12, fontWeight: "600" }}>
                  {candidate.kind} · {Math.max(1, Math.round(candidate.size_bytes / 1024))} KB
                </Text>
                <Text style={{ color: C.faint, fontSize: 11, marginTop: 2 }}>{candidate.path}</Text>
              </View>
            ))}
          </View>
        ) : null}
      </Card>

      <Card title="启动与删除">
        <RowActions>
          <Button
            label="启动条目"
            onPress={() => {
              startAdminLaunch({
                id,
                name: item.name || id,
                exe_path: item.exe_path ?? "",
              });
            }}
          />
          <Button label="删除条目" kind="danger" onPress={() => { void action("delete", { id }); }} />
        </RowActions>
        <Text style={{ color: C.faint, fontSize: 11, marginTop: 9 }}>
          删除只移除目录记录，不会删除磁盘上的程序文件。
        </Text>
      </Card>
    </View>
  );
}

/** 右侧详情：独立绑定作用域里读选中态与图标，选中/图标变化只重建这一小块，
 * 不再把整个内容区（含列表）拖进来重渲染。 */
function appDetailPanel() {
  const page = apps();
  if (page === null) return null;
  const id = selectedId();
  const icons = appIcons();
  const selected = listItems(page).find((item: any) => item.id === id) ?? null;
  return appDetail({ item: selected, icon: selected ? icons[selected.id] : undefined });
}

export function appsPage() {
  // 函数体只读数据级信号（apps / error）：列表数据变化本来就该重建页面；
  // 图标与选中态挪进 JSX 绑定（见 List children 与 appDetailPanel），
  // 避免「图标到达 / 点选条目」触发整页重建、丢掉列表滚动位置。
  const page = apps();
  const failure = error();
  if (page === null) {
    return (
      <LoadState
        title="正在读取应用列表…"
        error={failure}
        onRetry={() => { void refresh(); }}
      />
    );
  }
  const list = listItems(page);
  return (
    <View style={{ flex: 1, minHeight: 0 }}>
      <RowActions style={{ marginBottom: 12, alignItems: "center" }}>
        {kindTab({ kind: "game", label: "游戏", count: String(snapshot()?.catalog?.game?.total ?? "—") })}
        {kindTab({ kind: "app", label: "应用", count: String(snapshot()?.catalog?.app?.total ?? "—") })}
        <View style={{ flex: 1 }} />
        <Button
          label="重新扫描该类别"
          onPress={() => { void action("rescan", { kind: appKind() }); }}
        />
      </RowActions>

      <View style={{ flexDirection: "row", gap: 9, marginBottom: 10 }}>
        <Input
          value={search()}
          placeholder="搜索名称或 exe 路径"
          onChange={(event: { value: string }) => search.update(() => event.value)}
          style={{ ...inputStyle, flex: 1 }}
        />
        <Button label="查询" kind="primary" onPress={() => { void refresh(); }} />
      </View>

      <View style={{ flexDirection: "row", gap: 9, marginBottom: 14 }}>
        <Input
          value={addPath()}
          placeholder="添加：可执行文件完整路径（如 C:\\Games\\xx.exe）"
          onChange={(event: { value: string }) => addPath.update(() => event.value)}
          style={{ ...inputStyle, flex: 2 }}
        />
        <Input
          value={addName()}
          placeholder="显示名称（可选）"
          onChange={(event: { value: string }) => addName.update(() => event.value)}
          style={{ ...inputStyle, flex: 1 }}
        />
        <Button label="添加" kind="primary" onPress={() => { void addApp(); }} />
      </View>

      <ErrorBanner
        text={failure}
        onRetry={() => { void refresh(); }}
      />

      <View style={{ flex: 1, flexDirection: "row", gap: 14, minHeight: 0 }}>
        <View style={{ flex: 1.35, minHeight: 0 }}>
          <List
            style={{ flex: 1 }}
            each={list}
            estimatedItemSize={70}
            keyExtractor={(item: any) => String(item.id)}
            empty={(
              <Card>
                <EmptyBlock
                  title="该类别下没有条目"
                  detail="可填写上方路径手动添加，或在手机端添加后回到这里点「查询」"
                />
              </Card>
            )}
            children={(item: () => any) => (
              <AppRow
                item={item()}
                icon={appIcons()[item().id]}
                selected={selectedId() === item().id}
                onPress={() => selectApp(item())}
              />
            )}
          />
        </View>
        <View style={{ width: 360, minHeight: 0 }}>
          <Scroll style={{ flex: 1 }}>
            {appDetailPanel()}
          </Scroll>
        </View>
      </View>
    </View>
  );
}
