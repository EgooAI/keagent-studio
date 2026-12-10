import { recordAction } from "../lib/operationLog";
import { Link } from "react-router-dom";
import provinces from "../../electron/beike/provinces.json";
import slugs from "../../electron/beike/cities.json";
import { useBeikeListing } from "../lib/useBeikeListing";
import { request as productionRequest } from "./panoramaClient";
import type { VrImportStatus } from "../lib/propertyVr";
import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  App,
  Cascader,
  Button,
  Checkbox,
  Input,
  Modal,
  Segmented,
  Select,
  Switch,
  Tag,
} from "antd";
import { Search } from "lucide-react";
import {
  demoApi,
  getBeikeHouseDetail,
  searchBeikeHouses,
  serviceRequest,
} from "@keagent/api-client";
import type {
  BeikeDetailResult,
  BeikeHouse,
  BeikeSearchResult,
  Property,
} from "@keagent/shared-types";
import {
  beikeHouseToPropertyInput,
  supplementBeikeProperty,
} from "../lib/beike";
import { savePropertyVrLink } from "./PropertyForm";
import "./beike-import.css";

type BeikeCliStatus = {
  available: boolean;
  configured: boolean;
  reason: "not_configured" | "ready";
};

const cityOptions = Object.entries(provinces).map(([province, names]) => ({
  label: province,
  value: province,
  children: Object.entries(names).map(([name, pinyin]) => ({
    label: name,
    value: name,
    pinyin,
  })),
}));
const cityKey = "keagent.beike.last-city";
function initialCity() {
  try {
    const stored = localStorage.getItem(cityKey);
    if (stored && Object.hasOwn(slugs, stored)) return stored;
  } catch {}
  return "北京";
}
function listingNumber(value?: string) {
  return (value ?? "").normalize("NFKC").trim();
}
function validHouse(house: BeikeHouse) {
  return Boolean(
    house.title?.trim() ||
    house.community?.trim() ||
    house.areaSqm > 0 ||
    house.totalPriceWan > 0,
  );
}

const layoutOptions = [
  { value: "", label: "不限" },
  ...["一居", "两居", "三居", "四居", "五居及以上"].map((value) => ({
    value,
    label: value,
  })),
];

export function BeikeImportModal({
  open,
  properties,
  onClose,
  onManual,
}: {
  open: boolean;
  properties: Property[];
  onClose: () => void;
  onManual: () => void;
}) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const readBeike = useBeikeListing();
  const formId = useId();
  const [mode, setMode] = useState<"conditions" | "number">("conditions");
  const [source, setSource] = useState<"cli" | "browser">("cli");
  const [city, setCity] = useState(initialCity);
  useEffect(() => {
    if (open) setCity(initialCity());
  }, [open]);
  const [propertyNumber, setPropertyNumber] = useState("");
  const [location, setLocation] = useState("");
  const [layout, setLayout] = useState("");
  const [maxPrice, setMaxPrice] = useState("");
  const [result, setResult] = useState<
    (BeikeSearchResult | BeikeDetailResult) & { fromBrowser?: boolean }
  >();
  const [selected, setSelected] = useState<string[]>([]);
  const [supplementId, setSupplementId] = useState<string>();
  const [pending, setPending] = useState<"search" | "import" | null>(null);
  const [autoFetchVr, setAutoFetchVr] = useState(true);
  const byNumber = mode === "number";
  const browserQuery = byNumber && source === "browser" && !!window.desktop;
  const waitingForBrowser = browserQuery && pending === "search";
  const searchResult = result && "overBudget" in result ? result : undefined;
  const overBudget = searchResult?.overBudget ?? [];
  const hasHouses = !!(result?.houses.length || overBudget.length);
  const matchedHouse = byNumber ? result?.houses[0] : undefined;
  const existingByNumber = new Map(
    properties
      .filter((p) => !p.sample)
      .map((p) => [listingNumber(p.propertyNumber), p]),
  );
  const number = listingNumber(propertyNumber);
  const incomplete =
    result &&
    "incompleteIds" in result &&
    result.incompleteIds?.includes(number);
  const localMatch =
    byNumber && /^\d+$/.test(number) ? existingByNumber.get(number) : undefined;
  const existing =
    browserQuery && matchedHouse && localMatch?.id === supplementId
      ? localMatch
      : undefined;
  const status = useQuery({
    queryKey: ["beike-cli-status"],
    enabled: open,
    retry: false,
    queryFn: async () =>
      window.desktop
        ? ((await window.desktop.request("beikeCli.status")) as BeikeCliStatus)
        : serviceRequest<BeikeCliStatus>("/v1/beike-cli/status", {}),
  });

  const localOnly =
    byNumber && !browserQuery && status.data?.reason !== "ready";

  function clearResults() {
    setResult(undefined);
    setSelected([]);
    setSupplementId(undefined);
  }

  async function runSearch(supplement = false) {
    if (pending) return;
    const searchCity = city.trim();
    const area = location.trim();
    const budget = maxPrice.trim().normalize("NFKC");
    const budgetAmount = Number(budget);
    const id = number;
    if (localMatch && !supplement) return;
    if (supplement && (!localMatch || !window.desktop)) return;
    if (localOnly && !supplement) return;
    if (!Object.hasOwn(slugs, searchCity)) {
      recordAction("blocked_beike_city");
      message.warning({ key: "beike-validation", content: "请选择具体城市" });
      return;
    }
    if (byNumber && !/^\d+$/.test(id)) {
      recordAction("blocked_beike_number");
      message.warning({
        key: "beike-validation",
        content: "请输入一个纯数字的贝壳房源号",
      });
      return;
    }
    if (!byNumber && !area) {
      recordAction("blocked_beike_area");
      message.warning({
        key: "beike-validation",
        content: "请输入区域、商圈或小区",
      });
      return;
    }
    if (
      !byNumber &&
      budget &&
      (!/^\d+(?:\.\d+)?$/.test(budget) ||
        budgetAmount <= 0 ||
        !Number.isFinite(budgetAmount))
    ) {
      recordAction("blocked_beike_budget");
      message.warning({
        key: "beike-validation",
        content: "最高总价请输入大于 0 的数字，例如 500",
      });
      return;
    }
    const query = [area, layout, budget && `${budget}万以内`]
      .filter(Boolean)
      .join(" ");
    setPending("search");
    if (byNumber) {
      clearResults();
      if (supplement && localMatch) {
        setSource("browser");
        setSupplementId(localMatch.id);
      }
    }
    try {
      let rememberCity = true;
      if (byNumber) {
        const next =
          browserQuery || supplement
            ? await readBeike("detail", { city: searchCity, number: id })
            : await getBeikeHouseDetail(searchCity, [id]);
        if (!next) return;
        const match = next.houses.find(
          (house) => house.id === id && validHouse(house),
        );
        rememberCity = Boolean(match);
        const houses = match ? [match] : [];
        setResult({
          ...next,
          houses,
          returned: houses.length,
          fromBrowser: browserQuery || supplement,
        });
        setSelected(
          match && (supplement || !existingByNumber.has(match.id))
            ? [match.id]
            : [],
        );
      } else {
        const next = await searchBeikeHouses(searchCity, query);
        setResult({
          ...next,
          houses: next.houses.filter(validHouse),
          overBudget: next.overBudget?.filter(validHouse) ?? [],
        });
        setSelected([]);
      }
      try {
        if (rememberCity) localStorage.setItem(cityKey, searchCity);
      } catch {}
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setPending(null);
    }
  }

  function fillExample(withFilters: boolean) {
    setCity("北京");
    setLocation("望京");
    setLayout(withFilters ? "两居" : "");
    setMaxPrice(withFilters ? "500" : "");
  }

  async function importSelected() {
    if (pending || !result || !selected.length) return;
    const chosen = [...result.houses, ...overBudget].filter((house) =>
      selected.includes(house.id),
    );
    setPending("import");
    try {
      const failedIds: string[] = [];
      const reasons: string[] = [];
      const autoVrQueue: { prop: Property; city: string; number: string }[] = [];
      let duplicates = 0;
      for (const house of chosen) {
        if (!supplementId && existingByNumber.has(house.id)) {
          duplicates++;
          continue;
        }
        try {
          const input = beikeHouseToPropertyInput(house, result.city);
          if (result.fromBrowser && input.details) {
            input.details.browserVr = input.details.vrUrl
              ? "available"
              : "browserVr" in house && house.browserVr === "absent"
                ? "absent"
                : "unresolved";
          }
          let saved: Property;
          if (supplementId) {
            const workspace = await demoApi.getWorkspace();
            const current = workspace.properties.find(
              (p) =>
                p.id === supplementId &&
                listingNumber(p.propertyNumber) === house.id,
            );
            if (!current) throw new Error("原房源已变更，请重新查询");
            saved = await demoApi.updateProperty(
              current.id,
              supplementBeikeProperty(current, input),
            );
          } else {
            saved = await demoApi.createProperty(input);
          }
          if (result.fromBrowser && saved.details?.vrUrl) {
            try {
              const job = await productionRequest<VrImportStatus>(
                "property-vr-import",
                { propertyId: saved.id, background: true, onlyIfMissing: true },
              );
              const queryKey = ["property-vr-status", saved.id];
              await queryClient.cancelQueries({ queryKey });
              queryClient.setQueryData(queryKey, job);
            } catch (error) {
              message.warning(
                `房源已保存，全景图暂未开始下载：${error instanceof Error ? error.message : "请在房源详情中重试"}`,
              );
            }
          } else if (
            window.desktop &&
            autoFetchVr &&
            /^\d+$/.test(house.id)
          ) {
            autoVrQueue.push({
              prop: saved,
              city: result.city,
              number: house.id,
            });
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          if (/房源号.*(已存在|重复)/u.test(reason)) duplicates++;
          else {
            failedIds.push(house.id);
            reasons.push(house.id + " · " + reason);
          }
        }
      }
      const imported = chosen.length - failedIds.length - duplicates;
      recordAction("beike_import_saved", imported);
      if (failedIds.length)
        recordAction("beike_import_failed", failedIds.length);
      if (duplicates) recordAction("beike_import_skipped", duplicates);
      setSelected(failedIds);
      if (!failedIds.length) setResult(undefined);
      if (duplicates)
        message.info({
          key: "beike-duplicate",
          content: duplicates + " 套已在房源中心",
        });
      if (failedIds.length)
        message.warning({
          key: "beike-import-error",
          content: "导入失败：" + reasons.join("；"),
        });
      if (imported) {
        if (result.fromBrowser && !failedIds.length) onClose();
        message.success(
          supplementId ? "已补全房源资料" : `已导入 ${imported} 套贝壳房源`,
        );
        await queryClient.invalidateQueries(
          { queryKey: ["workspace"] },
          { cancelRefetch: false },
        );
        if (autoVrQueue.length > 0) {
          void (async () => {
            for (const item of autoVrQueue) {
              try {
                const link =
                  item.prop.details?.vrUrl ||
                  (await readBeike("vr", {
                    city: item.city,
                    number: item.number,
                  }));
                if (!link) continue;
                if (!item.prop.details?.vrUrl) {
                  await savePropertyVrLink(item.prop, link, queryClient);
                }
                const job = await productionRequest<VrImportStatus>(
                  "property-vr-import",
                  {
                    propertyId: item.prop.id,
                    background: true,
                    onlyIfMissing: true,
                  },
                );
                const queryKey = ["property-vr-status", item.prop.id];
                await queryClient.cancelQueries({ queryKey });
                queryClient.setQueryData(queryKey, job);
                await queryClient.invalidateQueries({
                  queryKey: ["workspace"],
                });
              } catch {
                // 单个房源后台获取 VR 失败时不阻塞其余房源，用户可在卡片上一键重试
              }
            }
          })();
        }
      }
    } finally {
      setPending(null);
    }
  }

  if (status.data?.reason !== "ready" && !byNumber) {
    return (
      <Modal
        className="beike-import-modal"
        centered
        title="从贝壳找房"
        open={open}
        onCancel={onClose}
        onOk={onManual}
        cancelText="关闭"
        okText="手动添加房源"
      >
        <p role="status">
          {status.isFetching
            ? "正在检查贝壳快速查询服务…"
            : status.isError
              ? "暂时无法连接贝壳找房，请重试。"
              : "暂未开通贝壳快速查询，请改用浏览器查询或手动添加。"}
        </p>
        <Button
          onClick={() => {
            setMode("number");
            setSource(window.desktop ? "browser" : "cli");
            clearResults();
          }}
        >
          {window.desktop ? "使用浏览器按房源号查询" : "按房源号查询"}
        </Button>
        {status.isError && (
          <Button
            data-diag="ui.BeikeImportModal.重试"
            loading={status.isFetching}
            onClick={() => void status.refetch()}
          >
            重试
          </Button>
        )}
      </Modal>
    );
  }

  return (
    <Modal
      className="beike-import-modal"
      centered
      title="从贝壳找房"
      open={open}
      width={820}
      closable={!waitingForBrowser}
      keyboard={!waitingForBrowser}
      mask={{ closable: !waitingForBrowser }}
      onCancel={onClose}
      footer={
        <>
          <Button
            data-diag="ui.BeikeImportModal.关闭"
            disabled={waitingForBrowser}
            onClick={onClose}
          >
            关闭
          </Button>
          <Button
            type={selected.length ? "default" : "primary"}
            htmlType="submit"
            form={formId}
            icon={<Search size={17} />}
            loading={pending === "search"}
            disabled={pending === "import" || !!localMatch || localOnly}
          >
            {byNumber ? "查询房源" : "搜索房源"}
          </Button>
          {hasHouses && (
            <Button
              type={selected.length ? "primary" : "default"}
              loading={pending === "import"}
              disabled={!selected.length || pending === "search"}
              onClick={importSelected}
            >
              {existing
                ? "补全已有房源"
                : byNumber
                  ? "导入这套房源"
                  : `导入选中（${selected.length}）`}
            </Button>
          )}
        </>
      }
    >
      <p className="beike-intro">选中房源后可导入房源中心。</p>
      <Segmented<typeof mode>
        className="beike-search-mode"
        aria-label="查找方式"
        value={mode}
        options={[
          { value: "conditions", label: "按条件搜索" },
          { value: "number", label: "按房源号查询" },
        ]}
        disabled={!!pending}
        onChange={(value) => {
          setMode(value);
          clearResults();
        }}
      />
      {byNumber && window.desktop && (
        <div className="beike-search-mode">
          <Segmented<"cli" | "browser">
            aria-label="房源号查询来源"
            value={source}
            disabled={!!pending}
            options={[
              {
                value: "cli",
                label: "快速查询",
                disabled: status.data?.reason !== "ready",
              },
              { value: "browser", label: "浏览器查询（可同步 VR）" },
            ]}
            onChange={(value) => {
              setSource(value);
              clearResults();
            }}
          />
        </div>
      )}
      {waitingForBrowser && (
        <p role="status">
          正在贝壳浏览器中查询房源。如需登录或人工验证，请在打开的窗口中完成。
        </p>
      )}
      <form
        id={formId}
        className="beike-search-form"
        onSubmit={(event) => {
          event.preventDefault();
          void runSearch();
        }}
      >
        {byNumber && (
          <div className="beike-search-field">
            <label htmlFor={`${formId}-property-number`}>贝壳房源号</label>
            <Input
              id={`${formId}-property-number`}
              value={propertyNumber}
              inputMode="numeric"
              placeholder="如 101138285186"
              onChange={(event) => {
                setPropertyNumber(event.target.value);
                clearResults();
              }}
              aria-required="true"
              disabled={!!pending}
            />
          </div>
        )}
        <div className="beike-search-field">
          <label htmlFor={`${formId}-city`}>城市</label>
          <Cascader
            id={`${formId}-city`}
            value={[
              cityOptions.find((p) => p.children.some((c) => c.value === city))
                ?.value ?? "",
              city,
            ]}
            options={cityOptions}
            allowClear={false}
            showSearch={{
              onSearch: (keyword) => {
                if (keyword.trim()) setCity("");
              },
              filter: (input, path) => {
                const leaf = path.at(-1)?.value as keyof typeof slugs;
                return (
                  path.some((item) =>
                    String(item.label).includes(input.trim()),
                  ) ||
                  slugs[leaf]?.includes(input.toLowerCase().trim()) ||
                  cityOptions
                    .find((p) => p.value === path[0]?.value)
                    ?.children.some(
                      (c) =>
                        c.value === leaf &&
                        c.pinyin.includes(input.toLowerCase().trim()),
                    ) === true
                );
              },
            }}
            onChange={(values) => {
              if (values?.length === 2) {
                setCity(String(values[1]));
                if (byNumber) clearResults();
              }
            }}
            disabled={!!pending}
          />
          {byNumber && <small>查询贝壳时使用此城市</small>}
        </div>
        {!byNumber && (
          <>
            <div className="beike-search-field">
              <label htmlFor={`${formId}-location`}>区域、商圈或小区</label>
              <Input
                id={`${formId}-location`}
                value={location}
                placeholder="如 望京、望京西园"
                onChange={(event) => setLocation(event.target.value)}
                aria-describedby={`${formId}-location-hint`}
                aria-required="true"
                disabled={!!pending}
              />
              <small id={`${formId}-location-hint`}>填一个地点就能搜。</small>
            </div>
            <div className="beike-search-field">
              <label htmlFor={`${formId}-layout`}>
                户型<span>（选填）</span>
              </label>
              <Select
                id={`${formId}-layout`}
                value={layout}
                options={layoutOptions}
                onChange={setLayout}
                virtual={false}
                disabled={!!pending}
              />
            </div>
            <div className="beike-search-field">
              <label htmlFor={`${formId}-price`}>
                最高总价<span>（选填）</span>
              </label>
              <Input
                id={`${formId}-price`}
                inputMode="decimal"
                value={maxPrice}
                placeholder="如 500"
                suffix={<span id={`${formId}-price-unit`}>万元</span>}
                onChange={(event) => setMaxPrice(event.target.value)}
                aria-describedby={`${formId}-price-unit`}
                disabled={!!pending}
              />
            </div>
            <div className="beike-examples">
              <span>北京示例 · 点选将切换至北京</span>
              <Button
                htmlType="button"
                autoInsertSpace={false}
                disabled={!!pending}
                onClick={() => fillExample(false)}
              >
                望京
              </Button>
              <Button
                htmlType="button"
                disabled={!!pending}
                onClick={() => fillExample(true)}
              >
                望京 · 两居 · 500万以内
              </Button>
            </div>
          </>
        )}
      </form>
      {localMatch && (
        <Alert
          type="info"
          showIcon
          title="已在房源中心"
          description={
            <>
              <Link
                to={`/properties/${encodeURIComponent(localMatch.id)}`}
                onClick={onClose}
              >
                {localMatch.title}
              </Link>{" "}
              · 房源号 {number}
            </>
          }
          action={
            window.desktop && !existing ? (
              <Button
                data-diag="ui.BeikeImportModal.从贝壳查询补全资料"
                disabled={!!pending}
                onClick={() => void runSearch(true)}
              >
                从贝壳查询补全资料
              </Button>
            ) : undefined
          }
        />
      )}
      {localOnly && !localMatch && (
        <p role="status">
          可核对已有房源号；查询新房源请改用浏览器查询或联系管理员开通快速查询。
        </p>
      )}
      {result && (
        <>
          {searchResult && (
            <p className="beike-summary" role="status">
              共找到 {searchResult.totalRecalled} 套相关房源，当前展示{" "}
              {searchResult.returned} 套
              {searchResult.strictBudgetWan != null &&
                `（已筛选 ${searchResult.strictBudgetWan} 万以内）`}
            </p>
          )}
          {matchedHouse && (
            <p className="beike-summary" role="status">
              房源号 {matchedHouse.id}
              {browserQuery &&
                ` · ${result.city} ${matchedHouse.district || ""}`}
              {matchedHouse.status && ` · ${matchedHouse.status}`}
              {result.fromBrowser &&
                ("vrUrl" in matchedHouse && matchedHouse.vrUrl
                  ? " · 含 VR 看房链接"
                  : "browserVr" in matchedHouse &&
                      matchedHouse.browserVr === "absent"
                    ? " · 暂无 VR"
                    : " · 暂未读到 VR 链接，可在房源详情重新获取")}
            </p>
          )}
          {hasHouses ? (
            <Checkbox.Group<string>
              className="beike-results"
              value={selected}
              onChange={setSelected}
              disabled={!!pending}
            >
              {result.houses.map((house) => (
                <HouseRow
                  key={house.id}
                  house={house}
                  existing={existingByNumber.has(house.id)}
                  supplement={!!existing}
                  selected={selected.includes(house.id)}
                />
              ))}
              {!!overBudget.length && (
                <Alert
                  className="beike-budget-warning"
                  type="warning"
                  showIcon
                  title={`${overBudget.length} 套超过预算，已单独列出`}
                />
              )}
              {overBudget.map((house) => (
                <HouseRow
                  key={house.id}
                  house={house}
                  existing={existingByNumber.has(house.id)}
                  supplement={!!existing}
                  overBudget
                  selected={selected.includes(house.id)}
                />
              ))}
            </Checkbox.Group>
          ) : (
            <p className="beike-empty" role="status">
              {incomplete
                ? "已查到该房源，但暂未返回完整详情。" +
                  (window.desktop ? "可切换到「浏览器查询」继续获取。" : "")
                : byNumber
                  ? "未查到该房源，请核对城市与房源号是否正确。"
                  : "没有符合条件的结果，请调整搜索条件。"}
            </p>
          )}
        </>
      )}
      {window.desktop && (
        <div
          style={{
            marginTop: 14,
            padding: "11px 14px",
            borderRadius: 10,
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            background: "color-mix(in srgb, var(--accent) 7%, var(--surface-subtle))",
            border: "1px solid color-mix(in srgb, var(--accent) 22%, var(--line))",
          }}
        >
          <div>
            <strong style={{ fontSize: 13 }}>
              导入后自动在后台下载全屋 3D 实景画面（推荐）
            </strong>
            <span className="muted" style={{ marginLeft: 8, fontSize: 13 }}>
              省去手动进详情页下载，实景就绪即可开拍
            </span>
          </div>
          <Switch
            aria-label="导入后自动在后台下载全屋 3D 实景画面"
            checked={autoFetchVr}
            disabled={!!pending}
            onChange={setAutoFetchVr}
          />
        </div>
      )}
    </Modal>
  );
}

function HouseRow({
  house,
  selected,
  overBudget,
  existing,
  supplement,
}: {
  house: BeikeHouse;
  selected: boolean;
  overBudget?: boolean;
  existing: boolean;
  supplement: boolean;
}) {
  return (
    <Checkbox
      className={`beike-house-row${selected ? " is-selected" : ""}`}
      disabled={existing && !supplement ? true : undefined}
      value={house.id}
    >
      <span className="beike-house-body">
        <span className="beike-house-top">
          <strong>{house.community}</strong>
          {existing && (
            <Tag color="blue">已在房源中心{supplement && " · 可补全资料"}</Tag>
          )}
          {overBudget && <Tag color="orange">超预算</Tag>}
          <b className="beike-house-price">总价 {house.totalPriceWan} 万</b>
        </span>
        <small className="beike-house-meta">
          <span>
            {house.layout} · {house.areaSqm}㎡
          </span>
          <span>{house.title}</span>
        </small>
      </span>
    </Checkbox>
  );
}
