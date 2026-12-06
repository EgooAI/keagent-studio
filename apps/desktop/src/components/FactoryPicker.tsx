import { useEffect, useId, useRef, useState } from "react";
import {
  Alert,
  App,
  Button,
  Checkbox,
  Input,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Tooltip,
} from "antd";
import { vrProgressText } from "../lib/propertyVr";
import type { TableRef } from "antd/es/table";
import { useQuery } from "@tanstack/react-query";
import { Building2, Search } from "lucide-react";
import {
  factoryRequest,
  templateKey,
  type FactoryProperties,
  type FactoryProperty,
  type FactoryTemplate,
} from "./factoryClient";
import type { Property } from "@keagent/shared-types";
import { initialPropertyFilters, roomType } from "../lib/propertyFilters";
import { PropertySearchFilters } from "./PropertySearchFilters";
import { formatPrice } from "./common";
import { Link } from "react-router-dom";
import "./factory-picker.css";

const PAGE_SIZE = 20;
const options = (values: string[]) =>
  values.map((value) => ({ value, label: value }));

function propertySize(row: FactoryProperty) {
  return [row.layout, row.areaSqm ? row.areaSqm + " ㎡" : ""]
    .filter(Boolean)
    .join(" · ");
}

function MaterialStatus({ row }: { row: FactoryProperty }) {
  if (row.importStatus === "importing")
    return <Tag color="processing">{vrProgressText(row.vrImport)}</Tag>;
  if (row.importStatus === "import_failed")
    return <Tag color="error">VR 获取失败</Tag>;
  if (row.importStatus !== "ready")
    return <Tag color="warning">未导入全景图</Tag>;
  return <Tag color="success">{row.sample ? "测试素材" : "素材就绪"}</Tag>;
}

function templateSpecs(template: FactoryTemplate) {
  return [
    template.config.language === "en-US" ? "英文" : "中文",
    template.config.videoMode === "avatar" ? "经纪人开场" : "房源开场",
    template.config.aspectRatio,
    template.config.resolution,
  ].join(" · ");
}

function TemplateDetail({
  template,
  onClose,
}: {
  template: FactoryTemplate;
  onClose: () => void;
}) {
  const [open, setOpen] = useState(true);
  const close = () => setOpen(false);
  return (
    <Modal
      open={open}
      centered
      width={520}
      title={template.name}
      className="factory-template-detail"
      classNames={{ mask: "factory-template-detail-mask" }}
      closable={{ "aria-label": "关闭模板详情" }}
      onCancel={close}
      afterClose={onClose}
      footer={
        <Button type="primary" onClick={close}>
          返回选择
        </Button>
      }
    >
      <p className="factory-template-detail-description">
        {template.description || "按房源图片顺序组织讲解。"}
      </p>
      <dl className="factory-template-detail-specs">
        <div>
          <dt>版本</dt>
          <dd>{template.version}</dd>
        </div>
        <div>
          <dt>画面比例</dt>
          <dd>{template.config.aspectRatio}</dd>
        </div>
        <div>
          <dt>分辨率</dt>
          <dd>{template.config.resolution}</dd>
        </div>
      </dl>
    </Modal>
  );
}

export function FactoryPicker({
  kind,
  value,
  templates,
  inventory,
  onClose,
  onConfirm,
  onProperties,
}: {
  kind: "property" | "template";
  value: string[];
  inventory: Property[];
  templates: FactoryTemplate[];
  onClose: () => void;
  onConfirm: (values: string[]) => void;
  onProperties: (
    rows: Pick<FactoryProperty, "id" | "title" | "propertyNumber">[],
  ) => void;
}) {
  const { message } = App.useApp();
  const checkboxPrefix = useId();
  const checkboxId = (id: string) =>
    `${checkboxPrefix}-${encodeURIComponent(id)}`;
  const templateTable = useRef<TableRef>(null);
  const [selected, setSelected] = useState(() => new Set(value));
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [criteria, setCriteria] = useState(initialPropertyFilters);
  const [language, setLanguage] = useState<string>();
  const [mode, setMode] = useState<string>();
  const [ratio, setRatio] = useState<string>();
  const [page, setPage] = useState(1);
  const [selecting, setSelecting] = useState(false);
  const [preview, setPreview] = useState<FactoryTemplate>();
  const property = kind === "property";
  const confirmed = property
    ? [...selected]
    : templates.map(templateKey).filter((key) => selected.has(key));
  const byNumber = criteria.mode === "number";
  const chosenRooms = criteria.rooms ?? [];
  const conditions = byNumber
    ? { exactNumber: criteria.propertyNumber?.trim() || "" }
    : {
        search: criteria.search,
        district: criteria.district,
        community: criteria.community,
        layouts: chosenRooms.length
          ? [
              ...new Set(
                inventory
                  .filter((p) => chosenRooms.includes(roomType(p.layout)))
                  .map((p) => p.layout),
              ),
            ]
          : undefined,
        minPrice: criteria.minPrice,
        maxPrice: criteria.maxPrice,
        minArea: criteria.minArea,
        maxArea: criteria.maxArea,
        material: criteria.material,
      };
  const query = {
    ...conditions,
    selectedIds: selectedOnly ? [...selected] : undefined,
  };
  const properties = useQuery({
    queryKey: ["factory-properties", query, page],
    queryFn: () =>
      factoryRequest<FactoryProperties>("properties", { ...query, page }),
    enabled: property,
    retry: false,
    refetchInterval: (q) =>
      q.state.data?.rows?.some((r) => r.importStatus === "importing")
        ? 2000
        : false,
  });
  const templateRows = property
    ? []
    : templates.filter(
        (t) =>
          (!selectedOnly || selected.has(templateKey(t))) &&
          (t.name + " " + (t.description || "") + " " + t.version)
            .toLowerCase()
            .includes(search.trim().toLowerCase()) &&
          (!language || t.config.language === language) &&
          (!mode || t.config.videoMode === mode) &&
          (!ratio || t.config.aspectRatio === ratio),
      );
  const templatePage = Math.min(
    page,
    Math.max(1, Math.ceil(templateRows.length / PAGE_SIZE)),
  );
  const shownTemplates = templateRows.slice(
    (templatePage - 1) * PAGE_SIZE,
    templatePage * PAGE_SIZE,
  );
  useEffect(() => {
    templateTable.current?.scrollTo({ top: 0 });
  }, [templatePage, search, language, mode, ratio, selectedOnly]);
  const propertyRows = properties.data?.rows || [];
  const matchCount = property ? properties.data?.total : templateRows.length;
  const toggle = (ids: string[], checked: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  const pageIds = property
    ? propertyRows
        .filter((row) => row.importStatus === "ready" || selected.has(row.id))
        .map((row) => row.id)
    : shownTemplates.map(templateKey);
  const paginate = {
    pageSize: PAGE_SIZE,
    showSizeChanger: false,
    onChange: setPage,
  };
  const chooseAll = async () => {
    if (!property) {
      toggle(templateRows.map(templateKey), true);
      return;
    }
    setSelecting(true);
    try {
      const result = await factoryRequest<{
        rows: Pick<FactoryProperty, "id" | "title" | "propertyNumber">[];
      }>("properties", {
        ...query,
        all: true,
      });
      toggle(
        result.rows.map((row) => row.id),
        true,
      );
      onProperties(result.rows);
    } catch (error) {
      void message.error(
        error instanceof Error ? error.message : "无法选择筛选结果",
      );
    } finally {
      setSelecting(false);
    }
  };
  const check = (id: string, label: string, disabled = false) => (
    <Checkbox
      id={checkboxId(id)}
      aria-label={"选择" + label}
      checked={selected.has(id)}
      disabled={selecting || (disabled && !selected.has(id))}
      onChange={(event) => {
        if (property) onProperties(propertyRows);
        toggle([id], event.target.checked);
      }}
    />
  );
  return (
    <Modal
      title={property ? "选择房源" : "选择视频模板"}
      open
      centered
      className={`factory-picker-modal ${property ? "factory-property-picker-modal" : "factory-template-picker-modal"}`}
      width={960}
      onCancel={onClose}
      okText={"确认选择（" + confirmed.length + "）"}
      cancelText="取消"
      okButtonProps={{ disabled: selecting }}
      onOk={() => {
        if (property) onProperties(propertyRows);
        onConfirm(confirmed);
      }}
      footer={(_, { OkBtn, CancelBtn }) => (
        <div className="factory-picker-footer">
          <span>
            已选 <strong>{confirmed.length}</strong>{" "}
            {property ? "套房源" : "个模板"}
          </span>
          <Space>
            <Button
              type="text"
              disabled={selecting}
              onClick={() => setSelected(new Set())}
            >
              清空选择
            </Button>
            <CancelBtn />
            <OkBtn />
          </Space>
        </div>
      )}
    >
      {property ? (
        <PropertySearchFilters
          inventory={inventory}
          value={criteria}
          disabled={selecting}
          onChange={(next) => {
            if (next.mode !== criteria.mode) setSelectedOnly(false);
            setCriteria(next);
            setPage(1);
          }}
        >
          <label className="property-filter-field">
            <span>素材状态</span>
            <Select
              aria-label="素材状态"
              placeholder="全部素材状态"
              disabled={selecting}
              allowClear
              options={[
                { value: "ready", label: "素材就绪" },
                { value: "incomplete", label: "缺少素材" },
              ]}
              value={criteria.material}
              onChange={(value) => {
                setCriteria({ ...criteria, material: value });
                setPage(1);
              }}
            />
          </label>
        </PropertySearchFilters>
      ) : (
        <Space wrap className="factory-tools factory-picker-filters">
          <Input
            data-diag-change="edit.FactoryPicker.搜索模板"
            aria-label="搜索模板"
            allowClear
            prefix={<Search size={15} />}
            placeholder="搜索名称、描述或版本"
            value={search}
            maxLength={120}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
          <Select
            aria-label="语言"
            placeholder="全部语言"
            className="factory-filter"
            allowClear
            value={language}
            options={[
              { value: "zh-CN", label: "中文" },
              { value: "en-US", label: "英文" },
            ]}
            onChange={(v) => {
              setLanguage(v);
              setPage(1);
            }}
          />
          <Select
            aria-label="视频模式"
            placeholder="全部模式"
            className="factory-filter"
            allowClear
            value={mode}
            options={[
              { value: "voiceover", label: "配音" },
              { value: "avatar", label: "露脸" },
            ]}
            onChange={(v) => {
              setMode(v);
              setPage(1);
            }}
          />
          <Select
            aria-label="视频比例"
            placeholder="全部比例"
            className="factory-filter"
            allowClear
            value={ratio}
            options={options(["9:16", "16:9"])}
            onChange={(v) => {
              setRatio(v);
              setPage(1);
            }}
          />
        </Space>
      )}
      <Space wrap className="factory-tools factory-picker-selection">
        <Checkbox
          checked={selectedOnly}
          disabled={selecting}
          onChange={(e) => {
            setSelectedOnly(e.target.checked);
            setPage(1);
          }}
        >
          仅看已选
        </Checkbox>
        <Checkbox
          checked={
            pageIds.length > 0 && pageIds.every((id) => selected.has(id))
          }
          indeterminate={
            pageIds.some((id) => selected.has(id)) &&
            !pageIds.every((id) => selected.has(id))
          }
          disabled={selecting || !pageIds.length}
          onChange={(e) => {
            if (property) onProperties(propertyRows);
            toggle(pageIds, e.target.checked);
          }}
        >
          全选本页
        </Checkbox>
        <Button
          size="small"
          onClick={() => void chooseAll()}
          loading={selecting}
          disabled={
            selectedOnly || (property ? !properties.data : !templateRows.length)
          }
        >
          全选筛选结果
        </Button>
        <span className="muted factory-picker-match-count" role="status">
          {matchCount !== undefined
            ? `符合条件 ${matchCount} 项`
            : properties.isPending && "正在读取房源…"}
        </span>
      </Space>
      {properties.isError && property && (
        <Alert
          showIcon
          type="error"
          title={properties.error.message}
          action={
            <Button onClick={() => void properties.refetch()}>重试</Button>
          }
        />
      )}
      {property &&
        byNumber &&
        !!criteria.propertyNumber?.trim() &&
        properties.isSuccess &&
        !propertyRows.length &&
        !selectedOnly && <Link to="/properties?import=1">导入房源</Link>}
      {property && byNumber && propertyRows.length === 1 && (
        <div className="factory-number-action">
          {propertyRows[0].importStatus === "ready" ? (
            <Button
              size="small"
              disabled={selecting}
              onClick={() => {
                onProperties(propertyRows);
                onConfirm([propertyRows[0].id]);
              }}
            >
              {[...selected].some((id) => id !== propertyRows[0].id)
                ? "只制作这套"
                : "选用这套"}
            </Button>
          ) : (
            <Link to={`/properties/${propertyRows[0].id}?tab=materials`}>
              {propertyRows[0].importStatus === "importing"
                ? "查看 VR 获取进度"
                : propertyRows[0].importStatus === "import_failed"
                  ? "去重新获取 VR 图"
                  : "去导入全景图"}
            </Link>
          )}
        </div>
      )}
      {property ? (
        <Table
          className="factory-picker-table factory-property-table"
          size="small"
          rowKey="id"
          rowClassName={(row) =>
            selected.has(row.id)
              ? "is-selected"
              : row.importStatus !== "ready"
                ? "is-unavailable"
                : ""
          }
          dataSource={propertyRows}
          loading={properties.isFetching}
          pagination={{
            ...paginate,
            current: properties.data?.page || 1,
            total: properties.data?.total || 0,
          }}
          scroll={{ y: "var(--factory-property-list-height, 390px)" }}
          locale={{
            emptyText: properties.isError
              ? "暂时无法显示房源"
              : byNumber
                ? criteria.propertyNumber?.trim()
                  ? "当前房源库未找到该房源号"
                  : "请输入完整房源号"
                : "没有符合条件的房源",
          }}
          columns={[
            {
              title: "",
              width: 52,
              render: (_, row) => {
                const blocked = row.importStatus !== "ready";
                const tip =
                  row.importStatus === "importing"
                    ? "该房源的 VR 全景图正在后台下载，完成后即可选择"
                    : row.importStatus === "import_failed"
                      ? "该房源的 VR 全景图获取失败，请先到房源详情重新获取"
                      : blocked
                        ? "该房源还没有导入 VR 全景图，请先到房源详情导入"
                        : undefined;
                const box = check(row.id, row.title, blocked);
                return tip ? <Tooltip title={tip}>{box}</Tooltip> : box;
              },
            },
            {
              title: "房源",
              render: (_, row) => (
                <label
                  className="factory-property-cell"
                  htmlFor={checkboxId(row.id)}
                >
                  <span className="factory-property-cover" aria-hidden="true">
                    <Building2 size={22} />
                    {row.image && (
                      <img
                        key={row.image}
                        loading="lazy"
                        alt=""
                        src={row.image}
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.hidden = true;
                        }}
                      />
                    )}
                  </span>
                  <span className="factory-property-name">
                    <strong>{row.title}</strong>
                    <small>
                      {[
                        row.propertyNumber || "无房源号",
                        row.community,
                        row.priceCents != null && formatPrice(row.priceCents),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                    <span className="factory-property-compact">
                      <span>
                        {[row.district, propertySize(row)]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                      <MaterialStatus row={row} />
                    </span>
                  </span>
                </label>
              ),
            },
            {
              title: "区域",
              dataIndex: "district",
              responsive: ["md"],
              width: 120,
              ellipsis: true,
            },
            {
              title: "户型 / 面积",
              width: 168,
              responsive: ["md"],
              render: (_, row) => propertySize(row) || "—",
            },
            {
              title: "素材状态",
              width: 124,
              responsive: ["md"],
              render: (_, row) => <MaterialStatus row={row} />,
            },
          ]}
        />
      ) : (
        <Table
          ref={templateTable}
          className="factory-picker-table factory-template-table"
          size="small"
          rowKey={templateKey}
          rowClassName={(row) =>
            selected.has(templateKey(row)) ? "is-selected" : ""
          }
          dataSource={shownTemplates}
          pagination={false}
          scroll={{ y: "var(--factory-template-list-height, 400px)" }}
          locale={{ emptyText: "没有符合条件的模板" }}
          columns={[
            {
              title: "",
              width: 52,
              render: (_, row) =>
                check(templateKey(row), row.name + " · " + row.version),
            },
            {
              title: "模板",
              render: (_, row) => (
                <label
                  className="factory-template-cell"
                  htmlFor={checkboxId(templateKey(row))}
                >
                  <strong>{row.name}</strong>
                  {row.description && (
                    <small className="factory-template-description">
                      {row.description}
                    </small>
                  )}
                  <span className="factory-template-compact">
                    版本 {row.version} · {templateSpecs(row)}
                  </span>
                </label>
              ),
            },
            {
              title: "版本",
              dataIndex: "version",
              width: 104,
              ellipsis: true,
              responsive: ["md"],
            },
            {
              title: "制作规格",
              width: 246,
              responsive: ["md"],
              render: (_, row) => templateSpecs(row),
            },
            {
              title: "",
              width: 76,
              render: (_, row) => (
                <Button
                  type="link"
                  size="small"
                  onClick={() => setPreview(row)}
                >
                  详情
                </Button>
              ),
            },
          ]}
        />
      )}
      {!property && templateRows.length > PAGE_SIZE && (
        <div className="factory-template-pager">
          <Button
            disabled={templatePage === 1}
            onClick={() => setPage(templatePage - 1)}
          >
            上一页
          </Button>
          <span>
            {templatePage} / {Math.ceil(templateRows.length / PAGE_SIZE)}
          </span>
          <Button
            disabled={templatePage * PAGE_SIZE >= templateRows.length}
            onClick={() => setPage(templatePage + 1)}
          >
            下一页
          </Button>
        </div>
      )}
      {preview && (
        <TemplateDetail
          template={preview}
          onClose={() => setPreview(undefined)}
        />
      )}
    </Modal>
  );
}
