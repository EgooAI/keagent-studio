import { recordAction } from "../lib/operationLog";
import { thumbnailURL } from "../components/MediaPreview";
import { imageProgressText, type ImageReport } from "../lib/beikeMaterials";
import { useQuickFetchPropertyVr } from "../lib/quickFetchPropertyVr";
import {
  isVrImporting,
  vrProgressText,
  vrStatusQuery,
  type VrImportStatus,
} from "../lib/propertyVr";
import { formatClientError } from "../lib/userError";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  App,
  Alert,
  Button,
  Empty,
  Form,
  Input,
  InputNumber,
  Modal,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Table,
  type TableColumnsType,
  Tabs,
  Tag,
  Tooltip,
  Upload,
} from "antd";
import {
  ArrowLeft,
  ArrowUpDown,
  ArrowUpRight,
  Building2,
  FileUp,
  LayoutGrid,
  List,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Upload as UploadIcon,
  X,
} from "lucide-react";
import { demoApi, isLive } from "@keagent/api-client";
import type { ImportResult, Property } from "@keagent/shared-types";
import { useWorkspace } from "../lib/workspace";
import { PageHeader, PropertyPhoto, formatPrice } from "../components/common";
import { parseCsv, propertyNumbersFromRows } from "../lib/importFile";
import { request as productionRequest } from "../components/panoramaClient";
import { PropertyForm, PropertyVrLinkForm } from "../components/PropertyForm";
import { BeikeImportModal } from "../components/BeikeImportModal";
import { PropertyInfoTab } from "../components/PropertyInfoTab";
import {
  PropertyMaterialsTab,
  type PropertyMaterialItem,
} from "../components/PropertyMaterialsTab";
import { PropertyRelatedTasks } from "../components/PropertyRelatedTasks";
import { DeletePropertyButton } from "../components/DeletePropertyButton";
import type { PanoramaScene } from "@keagent/shared-types";
import {
  demoPropertyActivity,
  emptyActivity,
  loadPropertyActivity,
} from "../lib/propertyActivity";
import {
  countActiveConditionFilters,
  initialPropertyLibraryQuery,
  invalidPropertyRange,
  matchesProperty,
  parsePropertyLibraryQuery,
  propertySortOptions,
  roomType,
  sortProperties,
  writePropertyLibraryQuery,
  type PropertyLibraryQuery,
  type PropertyPublishFilter,
  type PropertySortKey,
} from "../lib/propertyFilters";
import "./property-library.css";
import "./property-cards.css";
import "./property-detail.css";

const statusLabels = {
  published: "已发布过",
  unpublished: "未发布过",
  scheduled: "已排期",
};
const emptyInventory: Property[] = [];

function uniqueFacetOptions(values: string[]) {
  return [...new Set(values.filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
    .map((value) => ({ label: value, value }));
}

function formatRangeLabel(
  label: string,
  unit: string,
  min?: number,
  max?: number,
) {
  if (min != null && max != null) return `${label}：${min}–${max} ${unit}`;
  if (min != null) return `${label}：≥ ${min} ${unit}`;
  return `${label}：≤ ${max} ${unit}`;
}

export default function PropertiesPage() {
  const { data } = useWorkspace();
  const queryClient = useQueryClient();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const { fetchingId, fetchVrForProperty, imageProgress } =
    useQuickFetchPropertyVr();
  const inventory = data?.properties ?? emptyInventory;
  const hasImportingVr = useMemo(
    () => inventory.some((p) => p.importStatus === "importing"),
    [inventory],
  );
  useEffect(() => {
    if (!hasImportingVr) return;
    const timer = window.setInterval(() => {
      void queryClient.invalidateQueries({ queryKey: ["workspace"] });
    }, 2000);
    return () => window.clearInterval(timer);
  }, [hasImportingVr, queryClient]);
  const activity = useQuery({
    queryKey: ["douyin", "property-activity"],
    queryFn: loadPropertyActivity,
    enabled: isLive && !!data?.properties.length,
    refetchInterval: 30000,
    retry: false,
  });
  const [searchParams, setSearchParams] = useSearchParams();
  const query = useMemo(
    () => parsePropertyLibraryQuery(searchParams),
    [searchParams],
  );
  const latestQueryRef = useRef(query);
  latestQueryRef.current = query;
  const [searchInput, setSearchInput] = useState(query.search);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(
    searchParams.get("import") === "1",
  );
  const [manualOpen, setManualOpen] = useState(false);
  useEffect(() => {
    setSearchInput((current) =>
      current.trim() === query.search ? current : query.search,
    );
  }, [query.search]);
  const updateQuery = (
    patch: Partial<PropertyLibraryQuery>,
    options: { resetPage?: boolean } = {},
  ) => {
    const next: PropertyLibraryQuery = {
      ...latestQueryRef.current,
      ...patch,
      ...(options.resetPage ? { page: 1 } : {}),
    };
    latestQueryRef.current = next;
    setSearchParams((prev) => writePropertyLibraryQuery(next, prev), {
      replace: true,
    });
  };
  const districtOptions = useMemo(
    () => uniqueFacetOptions(inventory.map((p) => p.district)),
    [inventory],
  );
  const roomOptions = useMemo(
    () => uniqueFacetOptions(inventory.map((p) => roomType(p.layout))),
    [inventory],
  );
  const stats = useMemo(
    () => (isLive ? activity.data : data && demoPropertyActivity(data)),
    [activity.data, data],
  );
  const pendingLabel = activity.isError ? "统计暂时无法获取" : "统计加载中";
  const statFor = useCallback(
    (id: string) => stats?.get(id) ?? emptyActivity,
    [stats],
  );
  const statusLabel = useCallback(
    (id: string) => (stats ? statusLabels[statFor(id).status] : pendingLabel),
    [stats, statFor, pendingLabel],
  );
  const videoLabel = useCallback(
    (id: string) =>
      stats ? `已生成 ${statFor(id).videos} 条视频` : pendingLabel,
    [stats, statFor, pendingLabel],
  );
  const { sorted, counts, rangeError } = useMemo(() => {
    const criteria = {
      mode: "conditions" as const,
      search: query.search || undefined,
      material: query.material,
      district: query.district,
      rooms: query.rooms.length ? query.rooms : undefined,
      minPrice: query.minPrice,
      maxPrice: query.maxPrice,
      minArea: query.minArea,
      maxArea: query.maxArea,
    };
    const rangeError = invalidPropertyRange(criteria);
    const conditionMatched = rangeError
      ? []
      : inventory.filter((p) => matchesProperty(p, criteria));
    const counts = {
      all: conditionMatched.length,
      published: 0,
      unpublished: 0,
      scheduled: 0,
    };
    if (stats) for (const p of conditionMatched) counts[statFor(p.id).status]++;
    const filtered =
      query.status === "all"
        ? conditionMatched
        : conditionMatched.filter(
            (p) => stats && statFor(p.id).status === query.status,
          );
    const sorted = sortProperties(filtered, query.sort, (p) =>
      stats ? statFor(p.id).videos : p.videoCount,
    );
    return { sorted, counts, rangeError };
  }, [query, inventory, stats, statFor]);
  const waitingForFilter = !stats && query.status !== "all";
  const pageSize = 8;
  const currentPage = Math.min(
    query.page,
    Math.max(1, Math.ceil(sorted.length / pageSize)),
  );
  const pageRows = useMemo(
    () => sorted.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [sorted, currentPage],
  );
  const activeConditionCount = countActiveConditionFilters(query);
  const hasAnyFilter =
    Boolean(query.search.trim()) ||
    activeConditionCount > 0 ||
    query.status !== "all";
  const detailLinkState = useMemo(
    () => ({ returnSearch: location.search }),
    [location.search],
  );
  const columns = useMemo<TableColumnsType<Property>>(
    () => [
      {
        title: "房源",
        ellipsis: true,
        render: (_, p: Property) => (
          <Link
            to={`/properties/${p.id}`}
            state={detailLinkState}
            className="table-property"
            title={p.community}
          >
            <PropertyPhoto property={p} />
            <span>
              {p.community}
              <small>{p.propertyNumber}</small>
              {imageProgress?.[p.id] && (
                <small role="status">
                  {imageProgressText(imageProgress[p.id])}
                </small>
              )}
              {p.details?.browserVr && (
                <small>
                  <BrowserVrStatus property={p} />
                </small>
              )}
            </span>
          </Link>
        ),
      },
      {
        title: "户型",
        dataIndex: "layout",
        shouldCellUpdate: (a, b) => a.layout !== b.layout,
        width: 92,
        ellipsis: true,
      },
      {
        key: "area",
        title: "面积",
        width: 84,
        sorter: true,
        sortDirections: ["descend", "ascend"],
        sortOrder:
          query.sort === "area_asc"
            ? "ascend"
            : query.sort === "area_desc"
              ? "descend"
              : null,
        render: (_, p: Property) => (p.sample ? "未提供" : `${p.areaSqm} m²`),
      },
      {
        key: "price",
        title: "总价",
        width: 94,
        sorter: true,
        sortDirections: ["ascend", "descend"],
        sortOrder:
          query.sort === "price_asc"
            ? "ascend"
            : query.sort === "price_desc"
              ? "descend"
              : null,
        className: "library-table-price",
        render: (_, p: Property) =>
          p.sample ? "测试样例" : formatPrice(p.priceCents),
      },
      {
        key: "videos",
        title: "成片",
        width: 78,
        sorter: true,
        sortDirections: ["descend", "ascend"],
        sortOrder:
          query.sort === "videos_asc"
            ? "ascend"
            : query.sort === "videos_desc"
              ? "descend"
              : null,
        render: (_, p: Property) => videoLabel(p.id),
      },
      {
        title: "发布",
        width: 88,
        render: (_, p: Property) => <Tag>{statusLabel(p.id)}</Tag>,
      },
      {
        title: "操作",
        width: 124,
        fixed: "right",
        align: "right",
        render: (_, p: Property) => (
          <div className="library-table-actions">
            <DeletePropertyButton property={p} compact iconOnly />
            {p.importStatus !== "ready" || imageProgress?.[p.id] ? (
              <Tooltip title="房源素材就绪后即可制作视频">
                <Button
                  size="small"
                  type="link"
                  disabled
                  style={{ paddingInline: 0 }}
                >
                  {isVrImporting(p.vrImport)
                    ? vrProgressText(p.vrImport)
                    : "素材未就绪"}
                </Button>
              </Tooltip>
            ) : (
              <Link to={`/studio?propertyId=${p.id}`}>
                去拍短片 <ArrowUpRight size={14} aria-hidden="true" />
              </Link>
            )}
          </div>
        ),
      },
    ],
    [detailLinkState, query.sort, videoLabel, statusLabel, imageProgress],
  );
  if (!data) return null;
  const resetConditions = () =>
    updateQuery(
      {
        material: undefined,
        district: undefined,
        rooms: [],
        minPrice: undefined,
        maxPrice: undefined,
        minArea: undefined,
        maxArea: undefined,
      },
      { resetPage: true },
    );
  const clearAllFilters = () => {
    setSearchInput("");
    updateQuery(
      {
        ...initialPropertyLibraryQuery,
        sort: query.sort,
        view: query.view,
      },
      { resetPage: true },
    );
  };
  const activeChips: { key: string; label: string; onClear: () => void }[] = [];
  if (query.search.trim()) {
    activeChips.push({
      key: "search",
      label: `关键词：${query.search.trim()}`,
      onClear: () => {
        setSearchInput("");
        updateQuery({ search: "" }, { resetPage: true });
      },
    });
  }
  if (query.material) {
    activeChips.push({
      key: "material",
      label: `素材：${query.material === "ready" ? "素材已就绪" : "待补充素材"}`,
      onClear: () => updateQuery({ material: undefined }, { resetPage: true }),
    });
  }
  if (query.district) {
    activeChips.push({
      key: "district",
      label: `区域：${query.district}`,
      onClear: () => updateQuery({ district: undefined }, { resetPage: true }),
    });
  }
  if (query.rooms.length) {
    activeChips.push({
      key: "rooms",
      label: `户型：${query.rooms.join("、")}`,
      onClear: () => updateQuery({ rooms: [] }, { resetPage: true }),
    });
  }
  if (query.minPrice != null || query.maxPrice != null) {
    activeChips.push({
      key: "price",
      label: formatRangeLabel("总价", "万", query.minPrice, query.maxPrice),
      onClear: () =>
        updateQuery(
          { minPrice: undefined, maxPrice: undefined },
          { resetPage: true },
        ),
    });
  }
  if (query.minArea != null || query.maxArea != null) {
    activeChips.push({
      key: "area",
      label: formatRangeLabel("面积", "㎡", query.minArea, query.maxArea),
      onClear: () =>
        updateQuery(
          { minArea: undefined, maxArea: undefined },
          { resetPage: true },
        ),
    });
  }
  const pagination = {
    current: currentPage,
    pageSize,
    total: sorted.length,
    onChange: (nextPage: number) => updateQuery({ page: nextPage }),
    showSizeChanger: false,
    hideOnSinglePage: true,
  };
  return (
    <div className="studio-index-page property-library">
      <PageHeader
        title="房源画册"
        description="从贝壳导入房源时自动在后台拉取全屋 3D 实景；实景就绪后点击卡片即可进入影像工坊开拍。"
        actions={
          <>
            <Button
              data-diag="ui.PropertiesPage.手动添加"
              icon={<Plus size={16} />}
              onClick={() => setManualOpen(true)}
            >
              手动添加
            </Button>
            <Button
              data-diag="ui.PropertiesPage.导入房源"
              type="primary"
              icon={<UploadIcon size={16} />}
              onClick={() => setImportOpen(true)}
            >
              导入房源
            </Button>
          </>
        }
      />
      <div className="panel library-toolbar">
        <div className="library-toolbar-main">
          <div
            className="library-filters"
            role="group"
            aria-label="房源发布分类"
          >
            {(
              [
                ["all", "全部房源"],
                ["unpublished", "未发布过"],
                ["published", "已发布过"],
                ...(counts.scheduled || query.status === "scheduled"
                  ? ([["scheduled", "已排期"]] as const)
                  : []),
              ] as [PropertyPublishFilter, string][]
            ).map(([key, label]) => (
              <button
                type="button"
                disabled={key !== "all" && !stats && !!counts.all}
                aria-pressed={query.status === key}
                key={key}
                onClick={() => {
                  recordAction("property_filter", counts[key]);
                  updateQuery({ status: key }, { resetPage: true });
                }}
              >
                {label}
                <span>
                  {key === "all" || stats || !counts.all ? counts[key] : "—"}
                </span>
              </button>
            ))}
          </div>
          <div className="library-tools">
            <Input
              aria-label="搜索房源"
              className="library-search-input"
              placeholder="搜小区、房源号、标题或卖点"
              prefix={<Search size={15} aria-hidden="true" />}
              allowClear
              value={searchInput}
              onChange={(event) => {
                const nextValue = event.target.value;
                setSearchInput(nextValue);
                updateQuery({ search: nextValue }, { resetPage: true });
              }}
            />
            <Button
              type="default"
              className={`library-filter-toggle${filtersOpen || activeConditionCount > 0 ? " is-active" : ""}`}
              icon={<SlidersHorizontal size={15} aria-hidden="true" />}
              aria-expanded={filtersOpen}
              aria-controls="property-condition-drawer"
              onClick={() => setFiltersOpen((open) => !open)}
            >
              筛选
              {activeConditionCount > 0 && (
                <span className="library-filter-badge">
                  {activeConditionCount}
                </span>
              )}
            </Button>
            <Select<PropertySortKey>
              aria-label="房源排序"
              className="library-sort-select"
              popupMatchSelectWidth={false}
              prefix={<ArrowUpDown size={14} aria-hidden="true" />}
              value={query.sort}
              options={propertySortOptions}
              onChange={(sort) => updateQuery({ sort }, { resetPage: true })}
            />
            <Segmented
              aria-label="房源显示方式"
              value={query.view}
              onChange={(v) => {
                recordAction(v === "grid" ? "property_grid" : "property_list");
                updateQuery({ view: v === "table" ? "table" : "grid" });
              }}
              options={[
                {
                  value: "grid",
                  title: "卡片视图",
                  label: (
                    <>
                      <LayoutGrid size={18} aria-hidden="true" />
                      <span className="sr-only">卡片视图</span>
                    </>
                  ),
                },
                {
                  value: "table",
                  title: "表格视图",
                  label: (
                    <>
                      <List size={18} aria-hidden="true" />
                      <span className="sr-only">表格视图</span>
                    </>
                  ),
                },
              ]}
            />
          </div>
        </div>
        {(filtersOpen || Boolean(rangeError)) && (
          <div
            id="property-condition-drawer"
            className="library-filter-drawer"
            aria-label="房源条件筛选"
          >
            <div className="library-condition-grid">
              <label className="library-condition-field">
                <span>素材状态</span>
                <Select
                  aria-label="素材状态"
                  placeholder="全部素材状态"
                  allowClear
                  value={query.material}
                  options={[
                    { value: "ready", label: "素材已就绪" },
                    { value: "incomplete", label: "待补充素材" },
                  ]}
                  onChange={(material) =>
                    updateQuery({ material }, { resetPage: true })
                  }
                />
              </label>
              <label className="library-condition-field">
                <span>区域</span>
                <Select
                  aria-label="区域"
                  placeholder="全部区域"
                  allowClear
                  showSearch
                  value={query.district}
                  options={districtOptions}
                  onChange={(district) =>
                    updateQuery({ district }, { resetPage: true })
                  }
                />
              </label>
              <label className="library-condition-field">
                <span>户型</span>
                <Select
                  aria-label="户型"
                  mode="multiple"
                  maxTagCount="responsive"
                  placeholder="全部户型"
                  allowClear
                  value={query.rooms}
                  options={roomOptions}
                  onChange={(rooms) =>
                    updateQuery({ rooms }, { resetPage: true })
                  }
                />
              </label>
              <div
                role="group"
                aria-label="总价（万元）"
                className="library-condition-field"
              >
                <span>总价（万元）</span>
                <div className="library-condition-range">
                  <InputNumber
                    aria-label="最低总价"
                    placeholder="最低"
                    min={0}
                    value={query.minPrice ?? null}
                    onChange={(value) =>
                      updateQuery(
                        { minPrice: value ?? undefined },
                        { resetPage: true },
                      )
                    }
                  />
                  <span>至</span>
                  <InputNumber
                    aria-label="最高总价"
                    placeholder="最高"
                    min={0}
                    value={query.maxPrice ?? null}
                    onChange={(value) =>
                      updateQuery(
                        { maxPrice: value ?? undefined },
                        { resetPage: true },
                      )
                    }
                  />
                </div>
              </div>
              <div
                role="group"
                aria-label="面积（㎡）"
                className="library-condition-field"
              >
                <span>面积（㎡）</span>
                <div className="library-condition-range">
                  <InputNumber
                    aria-label="最小面积"
                    placeholder="最小"
                    min={0}
                    value={query.minArea ?? null}
                    onChange={(value) =>
                      updateQuery(
                        { minArea: value ?? undefined },
                        { resetPage: true },
                      )
                    }
                  />
                  <span>至</span>
                  <InputNumber
                    aria-label="最大面积"
                    placeholder="最大"
                    min={0}
                    value={query.maxArea ?? null}
                    onChange={(value) =>
                      updateQuery(
                        { maxArea: value ?? undefined },
                        { resetPage: true },
                      )
                    }
                  />
                </div>
              </div>
            </div>
            <div className="library-filter-drawer-footer">
              {rangeError ? (
                <small className="library-filter-error" role="alert">
                  {rangeError}
                </small>
              ) : (
                <span className="library-filter-hint">
                  按价格或面积区间筛选时自动跳过内置测试样例
                </span>
              )}
              <Button
                type="text"
                size="small"
                icon={<RotateCcw size={13} aria-hidden="true" />}
                disabled={activeConditionCount === 0}
                onClick={resetConditions}
              >
                重置条件
              </Button>
            </div>
          </div>
        )}
      </div>
      {activity.isError && (
        <Alert
          type="warning"
          showIcon
          title="房源统计暂时无法获取"
          action={
            <Button
              data-diag="ui.PropertiesPage.重试"
              onClick={() => void activity.refetch()}
            >
              重试
            </Button>
          }
        />
      )}
      <div className="library-results">
        <strong role="status">
          {waitingForFilter ? pendingLabel : `共 ${sorted.length} 套房源`}
        </strong>
        {activeChips.length > 0 && (
          <div className="library-active-chips" aria-label="当前已选条件">
            {activeChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                className="library-chip"
                onClick={chip.onClear}
                aria-label={`移除条件：${chip.label}`}
              >
                <span>{chip.label}</span>
                <X size={12} aria-hidden="true" />
              </button>
            ))}
            <button
              type="button"
              className="library-chip-clear"
              onClick={clearAllFilters}
            >
              清空筛选
            </button>
          </div>
        )}
        {!isLive && <span>房源资料为演示内容，不构成真实交易信息</span>}
      </div>
      {waitingForFilter ? null : !sorted.length ? (
        <div className="panel empty-panel">
          <Empty
            description={
              !data.properties.length
                ? "暂无房源"
                : rangeError
                  ? rangeError
                  : hasAnyFilter
                    ? "没有符合条件的房源"
                    : "该分类下暂无房源"
            }
          >
            {!data.properties.length ? (
              <Button type="primary" onClick={() => setImportOpen(true)}>
                导入房源
              </Button>
            ) : hasAnyFilter ? (
              <Button onClick={clearAllFilters}>清空筛选条件</Button>
            ) : null}
          </Empty>
        </div>
      ) : query.view === "grid" ? (
        <div className="property-grid">
          {pageRows.map((property) => {
            const ready = property.importStatus === "ready" || property.sample;
            const pictures = imageProgress?.[property.id];
            const vrActive =
              isVrImporting(property.vrImport) ||
              (property.importStatus === "importing" && !pictures);
            const querying = fetchingId === property.id;
            return (
              <article
                className="property-card flagship-glass"
                key={property.id}
              >
                <div className="card-cover-wrap">
                  <Link
                    to={`/properties/${property.id}`}
                    state={detailLinkState}
                    className="card-cover"
                  >
                    <span className="sr-only">
                      {property.community}房源详情
                    </span>
                    <span className="card-cover-placeholder" aria-hidden="true">
                      <Building2 size={28} strokeWidth={1.5} />
                      暂无房源封面
                    </span>
                    {property.image && (
                      <img
                        key={property.image}
                        src={thumbnailURL(property.image)}
                        alt=""
                        loading="lazy"
                        onError={(event) => {
                          event.currentTarget.hidden = true;
                        }}
                      />
                    )}
                    <div className="card-cover-gradient" aria-hidden="true" />
                    <span className="card-cover-state">
                      {statusLabel(property.id)}
                    </span>
                    <span className="card-cover-videos">
                      <Play size={11} fill="currentColor" aria-hidden="true" />
                      {videoLabel(property.id)}
                    </span>
                  </Link>
                  <div className="card-cover-headline">
                    <h2>
                      <Link
                        to={`/properties/${property.id}`}
                        state={detailLinkState}
                      >
                        {property.community}
                      </Link>
                    </h2>
                    <strong>
                      {property.sample
                        ? "内置样板"
                        : formatPrice(property.priceCents)}
                    </strong>
                  </div>
                </div>
                <div className="card-property-info">
                  <p className="card-property-summary">
                    {[
                      property.layout,
                      property.sample
                        ? "内置全屋全景"
                        : `${property.areaSqm} m²`,
                      property.district,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <p className="card-property-description">
                    {property.sellingPoints[0] || property.title}
                  </p>
                  <p className="card-property-number">
                    房源号 {property.propertyNumber}
                  </p>
                </div>
                <footer className="card-property-footer">
                  <div className="card-material-status" role="status">
                    {vrActive && (
                      <span
                        className="card-material-state"
                        data-status="importing"
                      >
                        {vrProgressText(property.vrImport)}
                      </span>
                    )}
                    {pictures && (
                      <span
                        className="card-material-state"
                        data-status="importing"
                      >
                        {imageProgressText(pictures)}
                      </span>
                    )}
                    {!vrActive && !pictures && (
                      <span
                        className="card-material-state"
                        data-status={
                          querying
                            ? "importing"
                            : ready
                              ? "ready"
                              : property.importStatus
                        }
                      >
                        {querying ? (
                          "正在获取素材…"
                        ) : property.importStatus === "import_failed" ? (
                          "素材未获取完整"
                        ) : property.details?.browserVr && !ready ? (
                          <BrowserVrStatus property={property} />
                        ) : ready ? (
                          "3D 实景已就绪"
                        ) : (
                          "缺少 3D 实景"
                        )}
                      </span>
                    )}
                  </div>
                  <DeletePropertyButton property={property} compact iconOnly />
                  {vrActive ? (
                    <Tooltip title="这套房源的 3D 实景正在后台下载，完成后会自动变为可拍">
                      <button
                        type="button"
                        className="card-action-pill is-busy"
                        onClick={() =>
                          void message.info(
                            "这套房源的 3D 实景正在后台下载，完成后即可拍摄短片，请稍候",
                          )
                        }
                      >
                        准备实景中…
                      </button>
                    </Tooltip>
                  ) : pictures || fetchingId === property.id ? (
                    <button
                      type="button"
                      className="card-action-pill is-busy"
                      disabled
                    >
                      获取房源素材
                    </button>
                  ) : !ready && window.desktop ? (
                    <button
                      type="button"
                      className="card-action-pill is-fetch"
                      onClick={() => void fetchVrForProperty(property)}
                    >
                      获取房源素材
                    </button>
                  ) : (
                    <Link
                      to={`/studio?propertyId=${property.id}`}
                      className="card-action-pill is-primary"
                    >
                      去拍短片 <ArrowUpRight size={14} aria-hidden="true" />
                    </Link>
                  )}
                </footer>
              </article>
            );
          })}
        </div>
      ) : (
        <div className="panel library-table">
          <Table
            rowKey="id"
            tableLayout="fixed"
            dataSource={pageRows}
            scroll={{ x: 740 }}
            pagination={pagination}
            onChange={(_pagination, _filters, sorter) => {
              if (Array.isArray(sorter)) return;
              const columnKey = sorter.columnKey;
              let nextSort: PropertySortKey = query.sort;
              if (!sorter.order) {
                if (
                  (columnKey === "area" &&
                    (query.sort === "area_asc" ||
                      query.sort === "area_desc")) ||
                  (columnKey === "price" &&
                    (query.sort === "price_asc" ||
                      query.sort === "price_desc")) ||
                  (columnKey === "videos" &&
                    (query.sort === "videos_asc" ||
                      query.sort === "videos_desc"))
                ) {
                  nextSort = "default";
                }
              } else if (columnKey === "area") {
                nextSort = sorter.order === "ascend" ? "area_asc" : "area_desc";
              } else if (columnKey === "price") {
                nextSort =
                  sorter.order === "ascend" ? "price_asc" : "price_desc";
              } else if (columnKey === "videos") {
                nextSort =
                  sorter.order === "ascend" ? "videos_asc" : "videos_desc";
              }
              if (nextSort !== query.sort)
                updateQuery({ sort: nextSort }, { resetPage: true });
            }}
            columns={columns}
          />
        </div>
      )}
      {query.view === "grid" && (
        <Pagination
          className="library-grid-pagination"
          align="end"
          {...pagination}
        />
      )}
      {isLive ? (
        <BeikeImportModal
          properties={data.properties}
          open={importOpen}
          onClose={() => setImportOpen(false)}
          onManual={() => {
            setImportOpen(false);
            setManualOpen(true);
          }}
        />
      ) : (
        <ImportModal open={importOpen} onClose={() => setImportOpen(false)} />
      )}
      {manualOpen && (
        <PropertyForm
          onClose={() => setManualOpen(false)}
          onSaved={(property) => navigate(`/properties/${property.id}`)}
        />
      )}
    </div>
  );
}

function ImportModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ImportResult>();
  async function submit(numbers = input.split(/[\s,，;；]+/).filter(Boolean)) {
    if (!numbers.length) {
      message.warning("请输入至少一个房源号");
      return;
    }
    setBusy(true);
    try {
      const next = await demoApi.importProperties(numbers);
      setResult(next);
      if (next.imported) message.success(`已导入 ${next.imported} 套演示房源`);
    } catch (error) {
      message.error((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function readFile(file: File) {
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("文件不能超过 5 MB");
      let rows: unknown[][];
      if (file.name.toLowerCase().endsWith(".xlsx")) {
        const { default: readXlsxFile } =
          await import("read-excel-file/browser");
        const sheets = await readXlsxFile(file);
        rows = sheets[0]?.data ?? [];
      } else if (file.name.toLowerCase().endsWith(".csv")) {
        rows = parseCsv(await file.text());
      } else {
        throw new Error("请选择 .csv 或 .xlsx 文件");
      }
      setInput(propertyNumbersFromRows(rows).join("\n"));
      setResult(undefined);
      message.success("文件已读取，请检查房源号后开始导入");
    } catch (error) {
      message.error((error as Error).message);
    }
    return false;
  }
  return (
    <Modal
      title="导入房源"
      open={open}
      onCancel={onClose}
      width={620}
      footer={
        <>
          <Button data-diag="ui.PropertiesPage.关闭" onClick={onClose}>
            关闭
          </Button>
          <Button type="primary" loading={busy} onClick={() => submit()}>
            开始模拟导入
          </Button>
        </>
      }
    >
      <p className="muted">
        暂未连接贝壳接口。输入房源号可体验模拟查询，也可上传 CSV / Excel 文件。
      </p>
      <Form layout="vertical">
        <Form.Item label="房源号（每行一个，自动去除空行与重复）">
          <Input.TextArea
            data-diag-change="edit.PropertiesPage.房源号列表"
            aria-label="房源号列表"
            rows={7}
            placeholder={"例如：\nSH10990312\nSH10990313\nSH10990314"}
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              setResult(undefined);
            }}
          />
        </Form.Item>
      </Form>
      <Upload
        beforeUpload={readFile}
        accept=".csv,.xlsx"
        showUploadList={false}
      >
        <Button icon={<FileUp size={16} />}>从 CSV / Excel 读取</Button>
      </Upload>
      <span className="muted inline-note">支持首列或“房源号”列，最大 5 MB</span>
      {busy && <p role="status">正在校验并获取模拟房源资料…</p>}
      {result && (
        <div className="import-result" role="status">
          <strong>本次导入完成</strong>
          <p>
            成功 {result.imported} 套 · 重复 {result.duplicates} 套 · 失败{" "}
            {result.failed.length} 套
          </p>
          {result.failed.length > 0 && (
            <>
              <p>失败项：{result.failed.join("、")}</p>
              <Button
                data-diag="ui.PropertiesPage.重试失败项"
                size="small"
                onClick={() => submit(result.failed)}
              >
                重试失败项
              </Button>
            </>
          )}
        </div>
      )}
    </Modal>
  );
}

type MaterialImportKind = "panorama" | "floorplan" | "still";

function BrowserVrStatus({ property }: { property: Property }) {
  const { data } = useQuery({
    ...vrStatusQuery(property.id, true),
    enabled: !!window.desktop,
  });
  if (data?.notice)
    return data.completed
      ? `已导入 ${data.completed} 个完整拍摄点`
      : "已保留部分单视角画面";
  if (data?.phase === "failed") return "全景图获取失败";
  const count =
    data?.phase === "succeeded" ? data.completed : property.panoramas?.length;
  if (count) return `已导入 ${count} 张全景图`;
  if (isVrImporting(data)) return vrProgressText(data);
  if (property.details?.vrUrl) return "已保存 VR 链接";
  return property.details?.browserVr === "absent"
    ? "暂无 VR"
    : "暂未读到 VR 链接";
}

export function PropertyDetailPage() {
  const { propertyId } = useParams();
  return propertyId ? (
    <PropertyDetail key={propertyId} propertyId={propertyId} />
  ) : null;
}

function PropertyDetail({ propertyId }: { propertyId: string }) {
  const [detailParams] = useSearchParams();
  const location = useLocation();
  const { data } = useWorkspace();
  const { message } = App.useApp();
  const navigate = useNavigate();
  const returnSearch =
    typeof (location.state as { returnSearch?: unknown } | null)
      ?.returnSearch === "string"
      ? (location.state as { returnSearch: string }).returnSearch
      : "";
  const listHref = returnSearch ? `/properties${returnSearch}` : "/properties";
  const queryClient = useQueryClient();
  const { fetchingId, fetchVrForProperty, imageProgress } =
    useQuickFetchPropertyVr();
  const [editing, setEditing] = useState(false);
  const [vrLookupError, setVrLookupError] = useState<{
    id: string;
    message: string;
  }>();
  const [addingVrLink, setAddingVrLink] = useState(false);
  const [activeImport, setActiveImport] = useState<
    MaterialImportKind | "startVr" | null
  >(null);
  const material = useQuery({
    queryKey: ["property-production-material", propertyId],
    enabled: !!window.desktop && !!propertyId,
    retry: false,
    queryFn: () =>
      productionRequest<{
        scenes: PanoramaScene[];
        vrFragments?: { index: number; face: string; url: string }[];
        references?: PanoramaScene[];
        beikeImageReport?: ImageReport;
        remoteSceneIds?: string[];
      }>("source-restore", {
        propertyId,
      }),
  });
  const property = data?.properties.find((p) => p.id === propertyId);
  const imageGroup = imageProgress?.[propertyId]?.group;
  const previousImageGroup = useRef(imageGroup);
  useEffect(() => {
    if (previousImageGroup.current && previousImageGroup.current !== imageGroup)
      void queryClient.invalidateQueries({
        queryKey: ["property-production-material", propertyId],
      });
    previousImageGroup.current = imageGroup;
  }, [imageGroup, propertyId, queryClient]);
  const vrJobKey = ["property-vr-status", propertyId];
  const vrJob = useQuery({
    ...vrStatusQuery(propertyId, !!property?.details?.browserVr),
    enabled: !!window.desktop && !!property && !property.sample,
  });
  const job = vrJob.data;
  const vrBusy =
    job?.phase === "downloading" ||
    job?.phase === "converting" ||
    job?.phase === "saving";
  useEffect(() => {
    if (job?.phase === "succeeded" || job?.phase === "failed") {
      void queryClient.invalidateQueries({
        queryKey: ["property-production-material", propertyId],
      });
      void queryClient.invalidateQueries({ queryKey: ["workspace"] });
    }
  }, [job?.phase, propertyId, queryClient]);
  const addMaterial = async (kind: MaterialImportKind) => {
    const prevSavedCount =
      (material.data?.scenes.length ?? 0) +
      (material.data?.references?.length ?? 0);
    setActiveImport(kind);
    try {
      const value = await productionRequest<{ count: number }>(
        "property-import",
        { propertyId, kind },
      );
      await Promise.all([
        material.refetch(),
        queryClient.invalidateQueries({ queryKey: ["workspace"] }),
      ]);
      const addedCount = Math.max(0, value.count - prevSavedCount);
      if (addedCount > 0) {
        const kindLabel =
          kind === "panorama"
            ? " VR 全景图"
            : kind === "floorplan"
              ? "户型图"
              : "普通实拍图";
        void message.success(`已添加 ${addedCount} 张${kindLabel}`);
      }
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "导入素材失败",
      );
    } finally {
      setActiveImport(null);
    }
  };
  const updateMaterial = async (input: {
    id: string;
    room: string;
    description: string;
    category?: "floorplan" | "photo";
  }) => {
    await productionRequest("property-material-update", {
      propertyId,
      ...input,
    });
    await Promise.all([
      material.refetch(),
      queryClient.invalidateQueries({ queryKey: ["workspace"] }),
    ]);
    void message.success("已更新素材信息");
  };
  const removeMaterial = async (item: PropertyMaterialItem) => {
    if (!item.id) return;
    await productionRequest("property-material-remove", {
      propertyId,
      id: item.id,
    });
    await Promise.all([
      material.refetch(),
      queryClient.invalidateQueries({ queryKey: ["workspace"] }),
    ]);
    void message.success("已删除该素材");
  };
  async function startSavedVr() {
    setActiveImport("startVr");
    setVrLookupError(undefined);
    try {
      const status = await productionRequest<VrImportStatus>(
        "property-vr-import",
        { propertyId, background: true },
      );
      await queryClient.cancelQueries({ queryKey: vrJobKey });
      queryClient.setQueryData(vrJobKey, status);
    } catch (error) {
      setVrLookupError({
        id: propertyId,
        message: error instanceof Error ? error.message : "未能启动 VR 导入",
      });
    } finally {
      setActiveImport(null);
    }
  }
  if (!data) return null;
  if (!property)
    return (
      <Empty description="房源不存在">
        <Button
          data-diag="ui.PropertiesPage.返回房源中心"
          onClick={() => navigate("/properties")}
        >
          返回房源中心
        </Button>
      </Empty>
    );
  const tasks = data.tasks.filter((t) => t.propertyId === property.id);
  const canEditMaterials = Boolean(window.desktop && !property.sample);
  const remoteCleared =
    Array.isArray(material.data?.remoteSceneIds) &&
    material.data.remoteSceneIds.length === 0;
  const panoramaItems: PropertyMaterialItem[] = material.data?.scenes.length
    ? material.data.scenes.map((scene, index) => ({
        id: scene.id,
        url: scene.url,
        room: scene.room || `房源图片 ${index + 1}`,
        description: scene.description || "",
        category: "panorama",
        editable: canEditMaterials && Boolean(scene.id),
      }))
    : remoteCleared
      ? []
      : (property.panoramas ?? []).map((url, index) => ({
          url,
          room: `房源图片 ${index + 1}`,
          description: "",
          category: "panorama",
          editable: false,
        }));
  const allReferences = material.data?.references ?? [];
  const floorplanItems: PropertyMaterialItem[] = allReferences
    .filter((ref) => (ref.category ?? "floorplan") !== "photo")
    .map((ref, index) => ({
      id: ref.id,
      url: ref.url,
      room: ref.room || `户型图 ${index + 1}`,
      description: ref.description || "",
      category: "floorplan",
      editable: canEditMaterials && Boolean(ref.id),
    }));
  const photoItems: PropertyMaterialItem[] = allReferences
    .filter((ref) => ref.category === "photo")
    .map((ref, index) => ({
      id: ref.id,
      url: ref.url,
      room: ref.room || `实拍图 ${index + 1}`,
      description: ref.description || "",
      category: "photo",
      communityPhoto: ref.beikeGroup === "community",
      editable: canEditMaterials && Boolean(ref.id),
    }));
  const hasPanoramas = panoramaItems.length > 0;
  const materialReadError =
    material.isError &&
    !material.error.message.includes("没有这套房源的本机素材记录");
  let materialReadFeedback: ReactNode;
  if (material.isLoading && !hasPanoramas) {
    materialReadFeedback = (
      <div role="status">
        正在读取房源素材…
        <Skeleton
          active
          title={false}
          paragraph={{ rows: 2 }}
          aria-label="正在读取房源素材"
        />
      </div>
    );
  } else if (materialReadError) {
    materialReadFeedback = (
      <Alert
        type="warning"
        showIcon
        title="本机素材暂时无法读取"
        description={material.error.message}
        action={
          <Button
            data-diag="ui.PropertiesPage.重新读取"
            size="small"
            onClick={() => void material.refetch()}
          >
            重新读取
          </Button>
        }
      />
    );
  }
  let materialNote: ReactNode;
  let panoramaActions: ReactNode;
  let fallbackFooterActions: ReactNode;
  if (property.sample) {
    if (hasPanoramas) materialNote = "内置素材已就绪，可直接创建视频任务。";
  } else if (window.desktop) {
    const browserVr = property.details?.browserVr;
    const useSavedLink = !!(
      browserVr &&
      property.details?.vrUrl &&
      !hasPanoramas &&
      job?.phase !== "failed"
    );
    materialNote = hasPanoramas
      ? "已添加 VR 全景图，可用于制作视频。"
      : useSavedLink
        ? "已保存贝壳 VR 链接，可直接下载全景图。"
        : browserVr === "absent"
          ? "贝壳详情页显示该房源暂无 VR。"
          : browserVr === "unresolved"
            ? "暂未读到可用的 VR 链接，可重新获取。"
            : "从贝壳获取素材会一起检查 VR、户型图、室内实拍和小区实景。已有如视链接时，可直接粘贴下载。";
    let progress: string | undefined;
    if (job?.phase === "downloading")
      progress = job.total
        ? `正在下载 VR 素材 ${job.completed}/${job.total}`
        : "正在读取 VR 素材…";
    if (job?.phase === "converting")
      progress = `正在转换全景图 ${job.completed}/${job.total}`;
    if (job?.phase === "saving") progress = "正在保存机位方向图…";
    if (job?.phase === "succeeded" && (hasPanoramas || job.notice))
      progress = job.notice ?? `已保存 ${job.completed} 个 VR 机位`;
    if (job?.phase === "failed")
      progress = job.notice ?? `链接已保存，全景图导入失败（${job.error}）。`;
    if (progress) materialNote = <span role="status">{progress}</span>;
    panoramaActions = (
      <>
        {property.details?.vrUrl &&
          (!hasPanoramas || job?.notice || job?.phase === "failed") &&
          !vrBusy && (
            <Button
              disabled={
                activeImport !== null ||
                vrBusy ||
                material.isPending ||
                materialReadError
              }
              onClick={() => void startSavedVr()}
            >
              {job?.notice
                ? "重新获取完整 VR 素材"
                : job?.phase === "failed"
                  ? "重试导入全景图"
                  : "从已存链接导入全景图"}
            </Button>
          )}
        <Button
          data-diag="ui.PropertiesPage.粘贴 VR 链接下载"
          disabled={
            hasPanoramas ||
            material.isPending ||
            materialReadError ||
            activeImport !== null ||
            vrBusy
          }
          onClick={() => {
            setVrLookupError(undefined);
            setAddingVrLink(true);
          }}
        >
          粘贴 VR 链接下载
        </Button>
        <Button
          data-diag="ui.PropertiesPage.添加 VR 全景图"
          loading={activeImport === "panorama"}
          disabled={activeImport !== null || vrBusy}
          onClick={() => void addMaterial("panorama")}
        >
          添加 VR 全景图
        </Button>
      </>
    );
  } else if (isLive) {
    materialNote = "请在桌面端管理 VR 全景原图、户型图与普通实拍图。";
  } else {
    fallbackFooterActions = (
      <Upload
        accept="image/*,video/*"
        showUploadList={false}
        beforeUpload={async (file) => {
          if (file.size > 100 * 1024 * 1024) {
            message.error("单个演示文件最大100 MB");
            return false;
          }
          await demoApi.updateProperty(property.id, {
            videoCount:
              property.videoCount + (file.type.startsWith("video/") ? 1 : 0),
            importStatus: "ready",
          });
          message.info(`已登记 ${file.name} 的演示素材信息，文件未上传或保存`);
          return false;
        }}
      >
        <Button icon={<Plus size={16} />}>添加演示素材</Button>
      </Upload>
    );
  }
  return (
    <div className="studio-index-page property-detail-page">
      <Link className="back-link" to={listHref}>
        <ArrowLeft size={18} aria-hidden="true" /> 房源画册
      </Link>
      <PageHeader
        title={property.community}
        description={`${property.city} · ${property.district} · 房源号 ${property.propertyNumber}`}
        actions={
          <>
            <DeletePropertyButton
              property={property}
              onDeleted={() => navigate(listHref, { replace: true })}
            />
            <Button
              disabled={property.sample || activeImport !== null || vrBusy}
              icon={<Pencil size={16} aria-hidden="true" />}
              onClick={() => setEditing(true)}
            >
              {property.sample ? "内置测试资料" : "编辑房源"}
            </Button>
            <Tooltip
              title={
                vrBusy
                  ? "这套房源的 VR 全景图正在后台下载，完成后即可创建视频"
                  : undefined
              }
            >
              <Button
                data-diag="ui.PropertiesPage.创建视频任务"
                type="primary"
                disabled={
                  vrBusy ||
                  property.importStatus !== "ready" ||
                  !!imageProgress?.[property.id]
                }
                onClick={() => navigate(`/studio?propertyId=${property.id}`)}
              >
                {vrBusy ? (
                  vrProgressText(job)
                ) : (
                  <>
                    创建视频任务 <ArrowUpRight size={16} aria-hidden="true" />
                  </>
                )}
              </Button>
            </Tooltip>
          </>
        }
      />
      {property.sample && (
        <Alert
          style={{ marginBottom: 20 }}
          type="info"
          showIcon
          title="内置测试房源，非真实在售房源"
          description="已附带两张原全景素材，使用模板文案和本机配音，无需贝壳接口或云端配音即可测试视频。两个场景来自不同地点；成片可预览、下载，不能作为正式房源视频发布。"
        />
      )}
      <Tabs
        className="property-detail-tabs"
        defaultActiveKey={
          detailParams.get("tab") === "materials" ? "materials" : "info"
        }
        items={[
          {
            key: "info",
            label: "房源资料",
            children: <PropertyInfoTab property={property} />,
          },
          {
            key: "materials",
            label: "制作素材",
            children: (
              <PropertyMaterialsTab
                panoramas={panoramaItems}
                floorplans={floorplanItems}
                photos={photoItems}
                vrFragments={material.data?.vrFragments}
                readFeedback={materialReadFeedback}
                note={
                  vrLookupError?.id === property.id ? (
                    <span role="status">{vrLookupError.message}</span>
                  ) : (
                    materialNote
                  )
                }
                panoramaActions={panoramaActions}
                listingAction={
                  canEditMaterials &&
                  property.city &&
                  /^\d+$/.test(
                    property.propertyNumber.normalize("NFKC").trim(),
                  ) && (
                    <Button
                      loading={
                        fetchingId === property.id ||
                        !!imageProgress?.[property.id]
                      }
                      disabled={!!activeImport || vrBusy || material.isPending}
                      onClick={() => void fetchVrForProperty(property)}
                    >
                      从贝壳获取房源素材
                    </Button>
                  )
                }
                imageReport={material.data?.beikeImageReport}
                imageProgress={imageProgress?.[property.id]}
                canUploadSupplementary={canEditMaterials}
                busy={
                  activeImport !== null ||
                  vrBusy ||
                  material.isPending ||
                  Boolean(materialReadError)
                }
                addingFloorplan={activeImport === "floorplan"}
                addingPhoto={activeImport === "still"}
                onAddFloorplan={() => void addMaterial("floorplan")}
                onAddPhoto={() => void addMaterial("still")}
                onUpdateMaterial={updateMaterial}
                onRemoveMaterial={removeMaterial}
                fallbackFooterActions={fallbackFooterActions}
              />
            ),
          },
          {
            key: "tasks",
            label: "关联任务",
            children: (
              <PropertyRelatedTasks propertyId={property.id} tasks={tasks} />
            ),
          },
        ]}
      />
      {editing && (
        <PropertyForm property={property} onClose={() => setEditing(false)} />
      )}
      {addingVrLink && (
        <PropertyVrLinkForm
          key={property.id}
          property={property}
          onClose={() => setAddingVrLink(false)}
        />
      )}
    </div>
  );
}
