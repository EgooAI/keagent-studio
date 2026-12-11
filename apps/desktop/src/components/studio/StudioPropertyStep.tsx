import { thumbnailURL } from "../MediaPreview";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  App,
  Button,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Spin,
  Tooltip,
} from "antd";
import {
  Building2,
  Check,
  Loader2,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import type { Property } from "@keagent/shared-types";
import { isVrImporting, vrProgressText } from "../../lib/propertyVr";
import { useQuickFetchPropertyVr } from "../../lib/quickFetchPropertyVr";
import { imageProgressText } from "../../lib/beikeMaterials";
import { BeikeImportModal } from "../BeikeImportModal";
import { PropertyForm } from "../PropertyForm";
import {
  factoryRequest,
  type FactoryProperties,
  type FactoryProperty,
} from "../factoryClient";
import { formatPrice } from "../common";

export interface StudioPropertyStepProps {
  selectedIds: string[];
  inventory: Property[];
  disabled?: boolean;
  onChange: (ids: string[]) => void;
  onProperties: (rows: FactoryProperty[]) => void;
}

export function StudioPropertyStep({
  selectedIds,
  inventory,
  disabled,
  onChange,
  onProperties,
}: StudioPropertyStepProps) {
  const { message } = App.useApp();
  const { fetchingId, fetchVrForProperty, imageProgress } =
    useQuickFetchPropertyVr();
  const [search, setSearch] = useState("");
  const [district, setDistrict] = useState<string>();
  const [material, setMaterial] = useState<"all" | "ready">("all");
  const [page, setPage] = useState(1);
  const [importOpen, setImportOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);

  const inventoryMap = useMemo(
    () => new Map(inventory.map((p) => [p.id, p])),
    [inventory],
  );

  const readyIds =
    material === "ready"
      ? inventory
          .filter(
            (p) =>
              p.importStatus === "ready" &&
              !imageProgress?.[p.id] &&
              fetchingId !== p.id,
          )
          .map((p) => p.id)
      : undefined;
  const query = useQuery({
    queryKey: [
      "studio-step1-properties",
      search,
      district,
      material,
      page,
      readyIds,
    ],
    queryFn: () =>
      factoryRequest<FactoryProperties>("properties", {
        search: search.trim() || undefined,
        district,
        selectedIds: readyIds,
        page,
      }),
    retry: false,
    placeholderData: (prev) => prev,
    refetchInterval: (q) =>
      q.state.data?.rows?.some((r) => r.importStatus === "importing")
        ? 2000
        : false,
  });

  const rows = query.data?.rows;
  const onPropertiesRef = useRef(onProperties);
  onPropertiesRef.current = onProperties;
  useEffect(() => {
    if (rows?.length) onPropertiesRef.current(rows);
  }, [rows]);

  // 默认将「3D 实景已就绪」的房源优先排在前面，减少新手误点未就绪房源
  const listRows = useMemo(() => {
    const base = (rows ?? []).map((row) => {
      const property = inventoryMap.get(row.id);
      const vrImport = property?.vrImport ?? row.vrImport;
      const active =
        isVrImporting(vrImport) ||
        row.importStatus === "importing" ||
        !!imageProgress?.[row.id] ||
        fetchingId === row.id;
      const importStatus = active
        ? "importing"
        : (property?.importStatus ?? "incomplete");
      return { ...row, importStatus, vrImport };
    });
    return [...base].sort((a, b) => {
      const aReady = a.importStatus === "ready" || a.sample ? 0 : 1;
      const bReady = b.importStatus === "ready" || b.sample ? 0 : 1;
      return aReady - bReady;
    });
  }, [rows, inventoryMap, imageProgress, fetchingId]);

  const selectedSet = new Set(selectedIds);

  function toggle(row: FactoryProperty) {
    if (disabled) return;
    if (selectedSet.has(row.id)) {
      onChange(selectedIds.filter((id) => id !== row.id));
      return;
    }
    const ready = row.importStatus === "ready" || row.sample;
    if (!ready) {
      if (imageProgress?.[row.id]) {
        void message.info(imageProgressText(imageProgress[row.id]));
        return;
      }
      if (row.importStatus === "importing" || fetchingId === row.id) {
        void message.info(
          "这套房源的 3D 实景正在后台下载，完成后会自动变为可选，请稍候",
        );
      } else {
        const inv = inventoryMap.get(row.id);
        void fetchVrForProperty(
          inv || {
            id: row.id,
            city: "",
            propertyNumber: row.propertyNumber || "",
            community: row.community,
            title: row.title,
          },
        );
      }
      return;
    }
    onChange([...selectedIds, row.id]);
  }

  return (
    <section
      className="wizard-canvas-step flagship-glass"
      aria-label="第一步：甄选房源"
    >
      <div className="wizard-step-header">
        <div>
          <h2>选择本次要拍摄的房源</h2>
          <p className="muted">
            支持单套精拍或勾选多套批量成片；3D
            实景已就绪的房源已为你优先排在最前。
          </p>
        </div>
        <div className="wizard-step-header-actions">
          {selectedIds.length > 0 && (
            <Button
              size="small"
              type="text"
              disabled={disabled}
              onClick={() => onChange([])}
            >
              清空已选 ({selectedIds.length})
            </Button>
          )}
          <Button icon={<Plus size={15} />} onClick={() => setImportOpen(true)}>
            原地导入贝壳房源
          </Button>
        </div>
      </div>

      <div className="wizard-filter-bar">
        <Input
          data-diag-change="edit.StudioPropertyStep.搜索房源"
          aria-label="搜索房源"
          placeholder="搜索小区名、房源标题或房源号"
          prefix={<Search size={15} />}
          value={search}
          allowClear
          style={{ width: 280, maxWidth: "100%" }}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
        />
        <Segmented
          value={material}
          onChange={(val) => {
            setMaterial(val as "all" | "ready");
            setPage(1);
          }}
          options={[
            { label: "实景就绪优先", value: "all" },
            { label: "只看实景就绪", value: "ready" },
          ]}
        />
        {(query.data?.districts?.length ?? 0) > 0 && (
          <Select
            allowClear
            placeholder="全部区域"
            style={{ width: 150 }}
            value={district}
            options={(query.data?.districts ?? []).map((d) => ({
              value: d,
              label: d,
            }))}
            onChange={(val) => {
              setDistrict(val);
              setPage(1);
            }}
          />
        )}
        <span className="wizard-filter-meta">
          共 {query.data?.total ?? listRows.length} 套房源 · 已选{" "}
          <strong>{selectedIds.length}</strong> 套
        </span>
      </div>

      {query.isPending && !listRows.length ? (
        <div className="wizard-loading-box">
          <Spin size="large" />
          <p className="muted">正在读取房源画册…</p>
        </div>
      ) : !listRows.length ? (
        <div className="wizard-empty-box">
          <Empty description="暂无符合条件的房源">
            <Button
              type="primary"
              icon={<Plus size={15} />}
              onClick={() => setImportOpen(true)}
            >
              从贝壳导入房源
            </Button>
          </Empty>
        </div>
      ) : (
        <>
          <div className="wizard-property-grid">
            {listRows.map((row) => {
              const selected = selectedSet.has(row.id);
              const inv = inventoryMap.get(row.id);
              const cover = row.image || inv?.image;
              const ready = row.importStatus === "ready" || row.sample;
              const importing =
                row.importStatus === "importing" || fetchingId === row.id;
              const importFailed = row.importStatus === "import_failed";
              const unreadyHint = imageProgress?.[row.id]
                ? imageProgressText(imageProgress[row.id])
                : importing
                  ? "正在后台下载 3D 实景，完成后自动可选"
                  : "点击获取这套房源的 VR、户型图及实拍素材";
              return (
                <Tooltip key={row.id} title={!ready ? unreadyHint : undefined}>
                  <button
                    type="button"
                    disabled={disabled || (importing && !selected)}
                    className={`wizard-property-card${selected ? " is-selected" : ""}${!ready ? " is-unready" : ""}`}
                    aria-pressed={selected}
                    onClick={() => toggle(row)}
                  >
                    <div className="wizard-property-cover">
                      {cover ? (
                        <img
                          src={thumbnailURL(cover)}
                          alt={row.title}
                          loading="lazy"
                        />
                      ) : (
                        <div className="wizard-property-placeholder">
                          <Building2 size={28} />
                          <span>暂无实景封面</span>
                        </div>
                      )}
                      <div
                        className="wizard-cover-gradient"
                        aria-hidden="true"
                      />
                      {selected && (
                        <span className="wizard-selected-pill">
                          <Check size={13} strokeWidth={2.8} /> 已选入本批
                        </span>
                      )}
                      <div className="wizard-cover-bottom">
                        <strong title={row.community || row.title}>
                          {row.community || row.title}
                        </strong>
                        {row.sample ? (
                          <span className="wizard-cover-price">内置样板</span>
                        ) : (
                          row.priceCents > 0 && (
                            <span className="wizard-cover-price">
                              {formatPrice(row.priceCents)}
                            </span>
                          )
                        )}
                      </div>
                    </div>
                    <div className="wizard-property-body">
                      <p className="wizard-property-specs">
                        {[
                          row.layout,
                          row.areaSqm > 0 && `${row.areaSqm}㎡`,
                          row.district,
                          row.propertyNumber && `房源号 ${row.propertyNumber}`,
                        ]
                          .filter(Boolean)
                          .join(" · ") || row.title}
                      </p>
                      <div className="wizard-property-foot">
                        <span
                          className={`wizard-state-text ${ready ? "is-ready" : importing ? "is-importing" : "is-missing"}`}
                        >
                          {row.sample ? (
                            <>
                              <Sparkles size={12} /> 样板实景就绪
                            </>
                          ) : ready ? (
                            "● 3D 实景已就绪"
                          ) : importing ? (
                            <>
                              <Loader2 size={12} className="spin-icon" />{" "}
                              <span>
                                {isVrImporting(row.vrImport) &&
                                  vrProgressText(row.vrImport)}
                                {isVrImporting(row.vrImport) &&
                                  imageProgress?.[row.id] && <br />}
                                {imageProgress?.[row.id] &&
                                  imageProgressText(imageProgress[row.id])}
                                {!isVrImporting(row.vrImport) &&
                                  !imageProgress?.[row.id] &&
                                  "正在获取素材…"}
                              </span>
                            </>
                          ) : importFailed ? (
                            "● 素材未获取完整"
                          ) : (
                            "● 缺少 3D 实景"
                          )}
                        </span>
                        <span className="wizard-pick-hint">
                          {selected
                            ? "点击取消"
                            : ready
                              ? "点击选入"
                              : importing
                                ? "请稍候"
                                : "获取房源素材"}
                        </span>
                      </div>
                    </div>
                  </button>
                </Tooltip>
              );
            })}
          </div>
          {(query.data?.total ?? 0) > 20 && (
            <div className="wizard-pagination">
              <Pagination
                current={query.data?.page ?? page}
                pageSize={20}
                total={query.data?.total ?? 0}
                showSizeChanger={false}
                onChange={(nextPage) => setPage(nextPage)}
              />
            </div>
          )}
        </>
      )}

      <BeikeImportModal
        open={importOpen}
        properties={inventory}
        onClose={() => {
          setImportOpen(false);
          void query.refetch();
        }}
        onManual={() => {
          setImportOpen(false);
          setManualOpen(true);
        }}
      />
      {manualOpen && (
        <PropertyForm
          onClose={() => setManualOpen(false)}
          onSaved={(property) => {
            setManualOpen(false);
            void query.refetch();
            void message.success(
              `已添加房源「${property.community || property.title}」`,
            );
          }}
        />
      )}
    </section>
  );
}
