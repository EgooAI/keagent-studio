import { thumbnailURL } from "../MediaPreview";
import { useEffect, useRef, useState } from "react";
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
  AlertCircle,
  Building2,
  Check,
  CheckCircle2,
  Loader2,
  Plus,
  Search,
  Sparkles,
} from "lucide-react";
import { Link } from "react-router-dom";
import type { Property } from "@keagent/shared-types";
import { vrProgressText } from "../../lib/propertyVr";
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
  const [search, setSearch] = useState("");
  const [district, setDistrict] = useState<string>();
  const [material, setMaterial] = useState<"all" | "ready">("all");
  const [page, setPage] = useState(1);

  const query = useQuery({
    queryKey: ["studio-step1-properties", search, district, material, page],
    queryFn: () =>
      factoryRequest<FactoryProperties>("properties", {
        search: search.trim() || undefined,
        district,
        material: material === "ready" ? "ready" : undefined,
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

  const listRows = rows ?? [];
  const inventoryMap = new Map(inventory.map((p) => [p.id, p]));
  const selectedSet = new Set(selectedIds);

  function toggle(row: FactoryProperty) {
    if (disabled) return;
    if (selectedSet.has(row.id)) {
      onChange(selectedIds.filter((id) => id !== row.id));
      return;
    }
    const ready = row.importStatus === "ready" || row.sample;
    if (!ready) {
      if (row.importStatus === "importing") {
        void message.info(
          "这套房源的 VR 全景图正在后台下载，完成后会自动变为可选，请稍候",
        );
      } else if (row.importStatus === "import_failed") {
        void message.warning(
          "这套房源的 VR 全景图获取失败，请先到房源详情页重新获取",
        );
      } else {
        void message.warning(
          "这套房源还没有导入 VR 全景图，请先到房源详情页导入后再制作视频",
        );
      }
      return;
    }
    onChange([...selectedIds, row.id]);
  }

  return (
    <section className="wizard-canvas-step" aria-label="第一步：挑选房源">
      <div className="wizard-step-header">
        <div>
          <h2>选择要制作视频的房源</h2>
          <p className="muted">
            点击卡片即可选中（支持单套精修或多套批量生成），建议优先选择「VR
            素材就绪」的房源。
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
          <Link to="/properties?import=1">
            <Button icon={<Plus size={15} />}>导入新房源</Button>
          </Link>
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
            { label: "全部房源", value: "all" },
            { label: "仅看 VR 素材就绪", value: "ready" },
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
          <p className="muted">正在读取房源库…</p>
        </div>
      ) : !listRows.length ? (
        <div className="wizard-empty-box">
          <Empty description="暂无符合条件的房源">
            <Link to="/properties?import=1">
              <Button type="primary" icon={<Plus size={15} />}>
                去导入房源
              </Button>
            </Link>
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
              const importing = row.importStatus === "importing";
              const importFailed = row.importStatus === "import_failed";
              const unreadyHint = importing
                ? "正在后台下载 VR 全景图，完成后自动可选"
                : importFailed
                  ? "VR 全景图获取失败，请前往房源详情重新获取"
                  : "未导入 VR 全景图，请前往房源详情导入";
              return (
                <Tooltip key={row.id} title={!ready ? unreadyHint : undefined}>
                  <button
                    type="button"
                    disabled={disabled}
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
                          <span>暂无实景图</span>
                        </div>
                      )}
                      <span
                        className={`wizard-material-badge${ready ? " is-ready" : ""}`}
                      >
                        {row.sample ? (
                          <>
                            <Sparkles size={12} /> 测试样板房
                          </>
                        ) : ready ? (
                          <>
                            <CheckCircle2 size={12} /> VR 素材就绪
                          </>
                        ) : importing ? (
                          <>
                            <Loader2 size={12} className="spin-icon" />{" "}
                            {vrProgressText(row.vrImport)}
                          </>
                        ) : importFailed ? (
                          <>
                            <AlertCircle size={12} /> VR 获取失败
                          </>
                        ) : (
                          "未导入全景图"
                        )}
                      </span>
                      <span
                        className={`wizard-check-circle${selected ? " is-checked" : ""}`}
                        aria-hidden="true"
                      >
                        {selected && <Check size={14} strokeWidth={2.8} />}
                      </span>
                    </div>
                    <div className="wizard-property-body">
                      <div className="wizard-property-head">
                        <strong title={row.community || row.title}>
                          {row.community || row.title}
                        </strong>
                        {row.priceCents > 0 && (
                          <span className="wizard-property-price">
                            {formatPrice(row.priceCents)}
                          </span>
                        )}
                      </div>
                      <p className="wizard-property-specs">
                        {[
                          row.layout,
                          row.areaSqm > 0 && `${row.areaSqm}㎡`,
                          row.district,
                        ]
                          .filter(Boolean)
                          .join(" · ") || row.title}
                      </p>
                      <div className="wizard-property-foot">
                        <small>
                          {row.propertyNumber
                            ? `房源号 ${row.propertyNumber}`
                            : "本地房源"}
                        </small>
                        <span className="wizard-pick-hint">
                          {selected
                            ? "已入选本批"
                            : importing
                              ? "获取中，请稍候"
                              : importFailed
                                ? "需重新获取"
                                : !ready
                                  ? "需先导入 VR 图"
                                  : "点击选中"}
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
                current={page}
                pageSize={20}
                total={query.data?.total ?? 0}
                showSizeChanger={false}
                onChange={setPage}
              />
            </div>
          )}
        </>
      )}
    </section>
  );
}
