# 公常路 × 光侨路 · 周五三维路口复现数据

**周五相机时间轴 · 17:00–18:00**　首页和成果分析使用同一时间轴。17:49:16.273 至 17:50:51 缺测约 95 秒。

本说明覆盖首页周五回放的全部 10 份输入。路口的形状由道路标注和网页建模参数共同确定，车和人按视频识别轨迹移动，信号灯按拟合时表切换。切换长引道全景或 R2 视图时，使用同一套时间、道路和轨迹。**这一路回放没有运行 SUMO。**

如果只想追查画面里的一辆车或一位行人，先看[两个实查示例](#examples)。要找某个字段，可直接在本文搜索英文列名。下表的链接打开本文件夹中的数据，最后一列是它在原项目 `survey/raw/TrafficVision_L5_Friday/` 下的相对路径。

| 数据文件 | 一条记录代表什么 | 文件规模 | 原项目相对路径 |
|---|---|---:|---|
| [road_geometry.json](./01%20道路几何与标定/road_geometry.json) | 道路进口、主横道和右转通道 | 4 个进口 | `source/evidence/road_geometry.json` |
| [camera_calibration.json](./01%20道路几何与标定/camera_calibration.json) | 相机映射、尺度与误差 | 2 段视频 | `docs/reference/camera_calibration.json` |
| [vehicle_tracks.parquet](./02%20机动车/vehicle_tracks.parquet) | 车辆在一帧中的一次观测 | 3,619,451 行 × 71 列 | `tracks/vehicle_tracks.parquet` |
| [motor_positions.csv.gz](./02%20机动车/motor_positions.csv.gz) | 一个车辆道路定位参考点 | 440,443 行 × 21 列 | `source/evidence/motor_positions.csv.gz` |
| [motor_entries.csv](./02%20机动车/motor_entries.csv) | 车辆经过上游断面 | 3,476 行 × 116 列 | `model/motor_entries.csv` |
| [motor_releases.csv](./02%20机动车/motor_releases.csv) | 车辆通过停止线或右转让行线 | 3,476 行 × 79 列 | `model/motor_releases.csv` |
| [pedestrian_tracks.parquet](./03%20行人/pedestrian_tracks.parquet) | 人员候选在一帧中的一次观测 | 2,653,676 行 × 74 列 | `tracks/pedestrian_tracks.parquet` |
| [trips.csv](./03%20行人/trips.csv) | 一段主路过街 | 155 行 × 72 列 | `source/friday/walk/trips.csv` |
| [slip_walks.csv](./03%20行人/slip_walks.csv) | 一段独立右转道过街 | 169 行 × 25 列 | `model/slip_walks.csv` |
| [signals_fit.csv](./04%20信号配时/signals_fit.csv) | 一段灯态不变的时间区间 | 390 行 × 27 列 | `input/camera/signals_fit.csv` |

**阅读顺序**　[时间和坐标](#basics) · [道路几何](#road) · [相机标定](#camera) · [人车逐帧轨迹](#tracks) · [机动车位置参考](#positions) · [驶入与放行](#motor) · [主路过街](#trips) · [右转道过街](#slips) · [信号配时](#signals) · [回放生成流程](#build)

<a id="basics"></a>
## 1. 先看时间、坐标和计数

### 视频和两套时钟

TrafficVision 使用周五两段高空视频 `L5A_165906_4K.mov` 和 `L5B_175051_4K.mov`。原片约 24 帧/秒，主检测约 12 次/秒，局部有补查，也会漏检。时间以视频显示时间戳（PTS）及断面穿越时刻插值为依据，直接用帧号除以 24 会产生偏差。这个文件夹保留了识别和处理结果，原视频、网页代码和三维模型资源需到各自的工程中查看。

| 时钟 | L5A | L5B | 用法 |
|---|---|---|---|
| 片内 `t_clip_s` | 从本片开头计秒 | 重新从 0 计秒 | 查原始帧、停车、过街。必须同时知道片号 |
| 相机 `t_camera_s` | 片内秒 − 54 | 片内秒 + 3,051 | **首页与成果分析采用**。17:00:00 为 0，负值早于调查时段 |
| 项目 `t_project_s` | 片内秒 | 片内秒 + 3,010 | 保留旧工程的拼接时间，供追溯 |

相机时间按原片创建时间估算，未与现场时钟校准。取相机秒 `[0, 3600)`，即含 17:00、不含 18:00。L5A 从片内第 54 秒开始使用，L5B 取前 549 秒。两段有效区间为 `[0, 2956.273333)` 和 `[3051, 3600)`，合计 3,505.273333 秒。中间缺测 94.726667 秒。缺测期间灯色、流量和排队情况未知，不能填零或跨段插值。

两版都保留原始记录，包括窗口外数据。机动车事件和逐帧轨迹用 `in_camera_hour=True` 筛选，再按 `t_camera_s` 排序。只有片内秒时，根据 `clip_id` 或 `journey_id` 的 L5A、L5B 前缀换算。行人事件按第 8、9 节的相机时间字段统计。旧字段 `in_hour`、`t_project_s` 和 `gate_time` 仅供追溯。

### 如何把同一目标的记录连起来

- **机动车**按 `journey_id` 关联逐帧轨迹、位置参考和两张事件表。上游表的 `release_event_id` 对应过线表的 `event_id`。同一车有两条事件时只绘制一次。局部跟踪号 `track_id` 可能变化，不能单独作为跨片主键。
- **行人**用 `journey_id` 找逐帧轨迹，用 `trip_id` 或 `slip_id` 区分过街段。右转道表优先用 `person_key` 归组，主路表按 `journey_id` 归组。`associated_leg_id` 指向上游处理工程的主路段，不能保证每一行都能直接匹配原始 `trip_id`。
- **信号**用相机秒寻找满足 `start_s ≤ t < end_s` 的区间。相同周期号可能对应许多行，不能只按周期号连接。

| 统计口径 | 本版首页采用量 | 为什么与文件行数不同 |
|---|---:|---|
| 机动车 | 3,726 个标识 | 3,333 条小时内驶入 + 3,315 条小时内过线 − 2,922 个共同标识 |
| 机动车轨迹 | 2,483,892 个采样点 | 2,478,041 个入选原点 + 5,851 个接续出口点。另有未关联轨迹、片外记录等未采用 |
| 行人 | 259 个标识 | 154 段主路过街、164 段右转道过街。一个人可能走多段路 |
| 行人轨迹 | 106,556 个采样点 | 66,558 个过街窗口内采样点 + 39,998 个过街前后采样点 |
| 信号 | 390 个时段 | 涵盖 M01 至 M22 共 22 个周期编号，包括窗口边界的周期片段 |

采样点数是生成关键帧前的来源计数。标识可能因遮挡而断裂或被误接，不能直接当作人工核定的独立车数、人数。统计上游流量看驶入表，统计放行量看过线表。

### 符号和证据等级

- `E / S / W / N` 依次表示东、南、西、北。机动车的进口按**从哪一侧驶来**命名。`W` 直行表示从西侧向东行驶。车道从中央分隔带向外自 1 编号。`L / LT / T` 为左转专用、直左混合、直行专用。
- `_s` 为秒，`_m` 为米，`_mps` 为米/秒，`_kmh` 为千米/小时，`_deg` 为度，`_px` 为像素。`_est` 表示估计。速度由米/秒换成千米/小时要乘 3.6。
- `True / False` 表示是或否。空单元格、`null` 和缺失数值可能是不可见、不适用或证据不足。**停车时长为 0 与没有停车记录必须分开处理。**
- `*_src` 是单个字段的来源。**A** 有直接视频事件或较强的进出对应证据，**B** 根据轨迹、车道或关联关系推断，**C** 依靠统计分布或先验补估。原工程还定义 **D** 为模型设定或仿真结果、**U** 为未知。A 也可能经过检测与插值，不等于人工实测。`source` 说明整条记录的生成方式，`human_reviewed` 才表示是否经过人工复核。
- CSV 使用 UTF-8，可用表格软件导入。`motor_positions.csv.gz` 保留原有 gzip 格式。两份 Parquet 超过常见电子表格单表行数上限，建议按标识筛选读取。文末有只读查询示例。

<a id="examples"></a>
## 2. 从首页反查两条记录

**例一 · 17:31:39 的南进口右转货车 `L5A-V007150`**

1. 在 `motor_entries.csv` 找到该标识。它在相机时间第 1,893.101220 秒经过南进口第 6 车道上游断面。`turn` 为 `unknown`，`turn_final` 为 `right`，`turn_src` 为 B。因此首页展示的是补判右转。
2. 在 `motor_releases.csv` 找到对应放行事件 `L5A-V007150-S-bypass`。它在第 1,907.539302 秒通过让行线，`union_exit_journey` 指向 `L5A-V007151`。
3. 在 `vehicle_tracks.parquet` 分别查两个 ID。首页在约 17:31:48.87 后接续出口记录。上游表 `strict_stop_s = 0`，因此短暂低速按缓行处理。这个例子说明，看到车速接近零不能直接认定发生了停车礼让。

**例二 · 17:00:11 的东侧行人 `L5A-P000153`**

1. `slip_walks.csv` 中的 `E_to_corner` 表示先穿过东侧独立右转道前往路角，片内时间窗约为 32.58 至 36.75 秒。这一段在 17:00 之前，不计入本次回放。
2. `trips.csv` 中的 `L5A-P000153-E_NS-1` 表示随后沿东侧主横道从北向南走，对应第 884 至 2,092 帧。
3. 在 `pedestrian_tracks.parquet` 中按同一标识和时间排序，可看到两段及其前后的连续观测。首页在第 11 秒显示的是主路过街阶段。窗口边界落在两帧之间时，画面采用窗口内实际可用的采样点。

<a id="road"></a>
## 3. 道路几何 · `road_geometry.json`

**来源**　TrafficVision 用航拍参考平面上的停止线、箭头、路缘、横道和安全岛标记，结合卫星影像比例尺估算长度。JSON 中以平面像素存放的点不能直接当作米。

**首页用法**　构建时用 `function_from_median` 校验车道功能，用 `stop_plan` 建立道路纵横轴，用横道中心线、长度及安全岛位置投影行人。三维道路由 `src/intersection/roads.ts` 和场景参数生成，主车道统一宽 3.2 米，直行车道与对向出口按中心线对齐。文件中的逐车道估宽用来描述原场地，画面没有逐条照搬这些宽度。

| 进口 | 左转专用 | 直左混合 | 直行专用 | 独立右转 | 合计 | 驶入表所用断面距停止线 |
|---|---:|---:|---:|---:|---:|---:|
| 东 E | 2 | 0 | 5 | 1 | 8 | 50 m |
| 西 W | 1 | 0 | 4 | 1 | 6 | 50 m |
| 南 S | 2 | 1 | 2 | 1 | 6 | 15 m，采用近断面 |
| 北 N | 1 | 1 | 2 | 1 | 5 | 14 m |

### 顶层和各进口 `arms`

下表中“进口内”指 `arms.E`、`arms.S`、`arms.W` 或 `arms.N` 下的同名键。例如 `arms.E.stop_plan` 是东进口停止线的折线点列。

| 字段 | 含义与使用说明 |
|---|---|
| `units` | 长度单位与尺度来源，注明没有现场测距。 |
| `coordinate_space` | 标注所处的半尺寸航拍参考平面。 |
| `order`、`arm_id` | 前者给出方向排列顺序，后者把 arm1 至 arm4 依次映射到 E、S、W、N。 |
| `arms`、`crosswalks`、`right_turns` | 按方向索引的进口、主横道和独立右转道对象。 |
| `main_lanes`、`slip_lanes` | 进口内主车道数和独立右转车道数，两者相加才是总数。 |
| `inbound_main_width_est_m`、`lane_width_mean_est_m` | 进口主道总宽及平均车道宽，估计米。 |
| `function_from_median`、`historical_web_function` | 由内向外的当前车道功能序列和旧网站序列。前者用于一致性检查。 |
| `marking_evidence`、`video_widths_est_m` | 对应每条车道的标线可辨程度和视频估宽。磨损标记表示判断有不确定性。 |
| `stop_plan`、`stop_v1_plan` | 当前停止线折线与旧版参考线，各点为参考平面 [x, y] 像素。 |
| `paint_reference_frames` | 用于查看路面箭头或标线的参考帧号。 |
| `upstream_est_m`、`closer_gate_est_m` | 上游常规断面与较近备选断面距停止线的估计距离，实际选用值查驶入表。 |
| `extrapolated`、`upstream_offset_plan` | 是否有外推，以及上游不同位置的偏移控制点对，单位为参考平面像素。 |
| `source` | 进口几何来源，本版为 estimated。 |

### 主横道 `crosswalks` 与独立右转道 `right_turns`

| 字段 | 含义与使用说明 |
|---|---|
| `directions` | 横道的两个过街方向。前缀表示横道所在侧，后两字母依次为起点侧和终点侧。 |
| `length_est_m`、`width_est_m` | 主横道沿过街方向的总长和横向宽度。 |
| `island_along_est_m`、`island_crossing_zone_width_est_m` | 沿行走方向穿过安全岛的距离和岛上可通行区域宽度。 |
| `half_in_est_m`、`half_out_est_m` | 分别跨越进口车道、出口车道的横道长度，行人实际先后顺序取决于走向。 |
| `plan_centerline`、`half_breakpoints` | 平面中心线的两端点，以及沿中心线到安全岛两侧分界点的距离，按参考平面像素记录。 |
| `in_marking_width_est_m`、`out_marking_width_est_m` | 进口侧和出口侧斑马线标线区估宽。 |
| `paint_note`、`calibration`、`provenance` | 现场标记判读说明、几何标定版本、标记文件与尺度说明。 |
| `source`、`verified` | 横道数据来源及是否完成核验。 |
| `crossing_est_m`、`width_est_m` | 右转道上行人横穿的估计长度、右转通道估宽，均在 right_turns 下。 |
| `to`、`yield_to_pedestrians` | 右转驶向的出口、礼让行人的通行说明。右转没有另设独立灯色。 |

<a id="camera"></a>
## 4. 相机和尺度标定 · `camera_calibration.json`

**来源**　上游工程把视频画面、半尺寸航拍参考图和北向上的 Esri 卫星底图配准。底图 100 米比例尺约跨 181 像素。地图标定有 6 个拟合点、3 个校核点和 1 个发生变化的点。校核点均方根误差约 **2.63 米**，只能反映该组地图点上的误差，不能保证每辆车、每一帧都有同样精度。

**首页用法**　生成脚本直接读取 `local_m_per_plan_pixel`（约 0.08462 米/平面像素）和 `map_check_rmse_est_m`。逐帧东、北坐标已由识别工程算好，网页不会再次用全部矩阵变换它们。详情卡显示的是相对卫星底图原点的坐标，三维绘制位置还要对齐建模车道，两者不可直接相减求车距。

| 字段 | 含义与使用说明 |
|---|---|
| `scale_source`、`ground_coordinates` | 比例尺的来源与读数误差、地面坐标约定。卫星图像素 (800, 600) 为原点，东为正 X，北为正 Y，无全球 GPS 变换。 |
| `image_ties`、`plan_size` | 图像匹配点的取得方式和参考平面 [宽, 高]，本版 1920 × 1080 像素。 |
| `drone_to_A0`、`plan_to_map` | 航拍参考平面到 A 片基准图 A0 的变换矩阵、参考平面到卫星图的变换矩阵。 |
| `A0_to_ground`、`local_m_per_plan_pixel` | A0 到局部地面米制坐标的矩阵、每个参考平面像素代表的估计米数。 |
| `per_clip_H`、`L5A`、`L5B` | 两片各自的平面映射矩阵。L5A 和 L5B 是 per_clip_H 下的片名键。3 × 3 矩阵作用于齐次坐标，变换后需除以第三分量。 |
| `controls` | 控制点对象列表，逐项字段见下表。 |
| `image_inliers`、`image_fit_rms_px` | 稳健拟合保留的图像匹配点数和图像拟合均方根残差，后者为像素。 |
| `map_fit_rmse_est_m`、`map_check_rmse_est_m` | 地图拟合点和留出校核点的均方根误差，约 1.08 米和 2.63 米。 |
| `independent_field_distance_error_m` | 独立现场测距误差。本版为空，表示缺少独立现场测距依据。 |
| `heldout_map_comparisons` | 未用于拟合的地图距离对照列表，仍来自同一底图。 |
| `valid_region_map`、`limitations` | 建议使用的区域及误差来源。上游远处、建筑边缘、坡度、透镜畸变和车顶偏移会影响投影。 |
| `tracking_fit`、`motion_checks` | 画面漂移校正方法说明、分片运动校核记录。说明里提到的中间文件仅供追溯。 |

### 标定列表中的子字段

| 字段 | 含义与使用说明 |
|---|---|
| `name`、`dx`、`dy` | controls 中的地标名、航拍参考图横纵像素坐标。 |
| `sx`、`sy`、`x_fit`、`y_fit` | 地标在卫星图上的标注横纵坐标，以及变换后预测的横纵坐标，均为像素。 |
| `use`、`residual_est_m` | 控制点用途（fit 拟合、check 校核、changed 地物变化）和该点估计残差，单位米。 |
| `a`、`b` | heldout_map_comparisons 中距离对照的两个地标名。 |
| `distance_map_est_m`、`distance_model_est_m` | 按底图量得的估距、变换模型给出的估距。 |
| `difference_m`、`abs_relative_error`、`source` | 模型距离减地图距离、绝对相对误差和对照来源。 |
| `clip_id`、`frames` | motion_checks 中的片号和参与运动校核的帧数。 |
| `min_inliers`、`median_independent_error_px`、`p95_independent_median_px` | 最少内点数、独立检查误差中位数、各帧独立误差中位数的第 95 百分位，后两项为像素。 |

<a id="tracks"></a>
## 5. 逐帧轨迹 · `vehicle_tracks.parquet` 和 `pedestrian_tracks.parquet`

**来源**　两份表来自 TrafficVision 的原始轨迹输出。这里的“原始”是相对于网页关键帧而言，数据已经过目标检测、跟踪、画面校正、片段关联与运动估算。每行是某个目标在某次采样时的观测，同一帧有很多目标。两表有 71 个共同字段，行人表另有 3 个字段。

**机动车表**有 3,619,451 行。首页按驶入和放行事件选取车辆，再检查出口候选。`smooth_x`、`smooth_y` 决定沿路前进和横移的依据，事件表提供车型、进口、转向和车道。上部和中部颜色辅助接续，模型涂装仅供示意。

**行人表**有 2,653,676 行。表内也有静止者、骑行、疑似推行和未知类别。首页按过街表的帧号或片内时间截取轨迹，并找回过街前后的可用观测。不能将文件全部标识当作实际过街人数。

### 两表共有的时间、身份和质量字段

| 字段 | 含义与使用说明 |
|---|---|
| `source_file`、`clip_id` | 原视频文件名和片号 L5A、L5B。 |
| `frame_id`、`obs`、`pts` | 原视频帧号、该帧内的观测序号、原始显示时间戳。PTS 使用媒体时间基，不能当作秒。 |
| `t_clip_s`、`t_project_s`、`t_camera_s` | 同一观测的片内秒、项目秒和相机秒。首页按相机秒播放。 |
| `in_hour`、`in_camera_hour` | 该点是否落入项目小时、相机小时，两个判断互相独立。 |
| `track_id`、`segment_id` | 局部跟踪编号和切分后的轨迹段编号。跟踪中断或换号后需要再关联。 |
| `journey_no`、`journey_id` | 片内行程序号和带片号、对象类型的行程标识。V 表示车，P 表示人员候选。 |
| `class_inferred` | 轨迹级推断类别。车包括 car、van、truck、bus、uncertain_motor。人包括 walking、running_candidate、stationary_person、possible_pushing、两类骑行及 unknown。 |
| `region_id`、`occlusion` | 所处区域代码与潜在遮挡区域，如 in_W、wait_SE、NW_tree。遮挡标签不等于已经丢帧。 |
| `quality_flag` | 轨迹质量或疑点。standard 为常规，short 为过短，few_observations 为点少，low_score 为低分，gap_check、joined_check、fragmented 分别提示空档、接续或碎片问题。 |
| `review_status`、`human_reviewed`、`source` | 复核状态、是否人工复核、来源。detected 表示源于检测，candidate 为候选，unresolved 为尚未解决。 |

### 检测框、颜色和分类证据

下列检测器内部字段主要用于追查误识别。包内没有完整模型码表和所有分数的计算公式。保留编码的原义，不把分数解释成人工核验概率。

| 字段 | 含义与使用说明 |
|---|---|
| `x1`、`y1`、`x2`、`y2` | 检测框左上角和右下角的像素坐标，依次为左、上、右、下。 |
| `kf_x1`、`kf_y1`、`kf_x2`、`kf_y2` | 跟踪滤波后的框边界，顺序与检测框相同，单位像素。 |
| `confidence`、`score`、`views` | 检测置信度、处理后评分和支持该检测的视图数。首页使用 confidence 汇总轨迹可信程度。 |
| `category`、`raw_class`、`kind` | 整理后的类别码、原模型类别码、对象大类码。本批机动车 kind 为 2，人员候选为 0。查可读类别优先看 class_inferred。 |
| `tile`、`model_code`、`pass_id` | 检测分块、模型和检测轮次的内部编号，不能作为目标 ID。 |
| `top_b`、`top_g`、`top_r` | 检测框上部蓝、绿、红通道特征，范围 0 至 255。用于车辆颜色分组和接续核对。 |
| `mid_b`、`mid_g`、`mid_r` | 框中部蓝、绿、红通道特征，辅助比较出口段外观。 |
| `bot_b`、`bot_g`、`bot_r`、`contrast` | 框底部蓝、绿、红通道特征和对比度指标，用于识别排查。 |
| `walk_score`、`rider_score`、`vis_motor`、`coco_score` | 步行、骑行、机动车及 COCO 类别检测的支持分数，反映不同识别线索。 |
| `bike_score`、`bike_cat` | 相关两轮目标的检测分数和类别码。 |
| `bike_dist`、`bike_obs` | 与候选两轮目标的关联距离指标和观测序号。可见 −1 占位，不能据此计算实际米制车距。 |

### 从画面位置到速度读数

| 字段 | 含义与使用说明 |
|---|---|
| `ref_x`、`ref_y` | 目标在识别参考画面中选取的定位点横纵像素，人员通常取足底附近，车辆采用车身参考点。 |
| `a0_x`、`a0_y` | 对齐到 A0 基准图后的横纵像素。 |
| `map_x`、`map_y` | 投影到航拍参考平面的横纵像素，不能直接当作经纬度。 |
| `smooth_x`、`smooth_y` | 平滑后的参考平面位置。生成脚本乘以标定尺度后计算沿路位移、横向变化和过街进度。 |
| `east_m_est`、`north_m_est` | 相对标定原点向东、向北的估计米数。用于详情卡的东向 X 和北向 Y。 |
| `vx_est_mps`、`vy_est_mps` | 轨迹平面两轴的估计速度分量，单位米/秒。不能直接当成真东、真北分量。 |
| `speed_est_mps` | 视频轨迹估计速率，米/秒。是速度卡和速度曲线的主要来源，缺值时由相邻有效点插值，整段缺失才按平面位移估计。 |
| `gap_before_s` | 距前一观测的时间间隔，首点可能为空。可用于排查缺帧。 |
| `heading_deg_est` | 行进方位估计，从正北顺时针计角，正东为 90°。低速或无有效方向时首页可显示空值。 |

### 仅在 `pedestrian_tracks.parquet` 中出现

| 字段 | 含义与使用说明 |
|---|---|
| `bike_journey_no` | 关联的两轮目标行程序号，常见 0 表示无可用关联。 |
| `bike_rel_mps_est` | 人员与关联两轮目标的估计相对速度指标，米/秒。 |
| `bike_comotion` | 是否检测到与两轮目标共同运动的迹象。可辅助识别骑行，首页不靠此列直接生成自行车。 |

<a id="positions"></a>
## 6. 车辆道路定位参考 · `motor_positions.csv.gz`

**来源**　上游识别工程把机动车轨迹与进口、出口及车道位置相匹配，导出约 2 Hz 的稀疏参考点，共 440,443 行。该文件可以用支持 gzip 的 CSV 阅读器直接打开。

**首页用法**　脚本读取 `journey_id`、`t_clip_s`、`mx`、`my`、`d_m`、`lane_m`、`out_distance_m` 七列。先用停止线定方向，再利用稀疏点校正高频轨迹的纵向和横向位置。出口位置还用于估计车辆接入哪条车道。每秒约两点的表只提供参照，画面中两点之间的运动仍有高频轨迹作为依据。

| 字段 | 含义与使用说明 |
|---|---|
| `journey_id`、`frame_id`、`t_clip_s`、`track_id` | 车辆行程标识、视频帧号、片内秒和原始跟踪编号。 |
| `speed_est_mps`、`confidence` | 该采样点的速度估计和检测置信度，供核对。 |
| `top_b`、`top_g`、`top_r` | 检测框上部蓝、绿、红通道特征。 |
| `mid_b`、`mid_g`、`mid_r` | 中部蓝、绿、红通道特征。 |
| `arm`、`d_m` | 参考进口及沿进口方向距停止线的有符号距离，通常过线前为正，单位米。右转另按让行线校正。 |
| `lane_m`、`lane_est` | 从进口近中央分隔带一侧起算的横向米数、估计车道序号。横向位置连续变化，车道号为离散值。 |
| `best_out`、`out_distance_m` | 最匹配的出口方向及相对出口参考断面的有符号距离。无匹配时可见空出口和 −1000 占位，不能按实际距离解读。 |
| `mx`、`my` | 参考平面换算后的局部米制坐标，与平滑平面位置对照使用，区别于东、北坐标。 |
| `box_area` | 图像检测框面积，单位为像素平方，不能用来直接量车身面积。 |

<a id="motor"></a>
## 7. 机动车事件 · `motor_entries.csv` 与 `motor_releases.csv`

**来源**　TrafficVision 将轨迹穿越虚拟断面的时间、位置、车型和转向证据整理为事件。原工程的 `code/motor.py` 再关联车道、出口、停车、拟合信号和补判结果。两份表分别保留驶入和放行事件，均含相机小时之外的行。恰好都是 3,476 行，行号并不对应。

**首页用法**　两表分别取 `in_camera_hour=True`，按 `journey_id` 求并集。可配对时用驶入表的描述作为车辆元数据，利用放行表约束过线时刻、车道和出口。仅有一侧记录时保留可用轨迹。字段 `input_role` 描述上游工程的用途，首页实际读取两张表。

### 7.1 两表共有的 59 个字段

| 字段 | 含义与使用说明 |
|---|---|
| `source_file`、`clip_id` | 来源视频文件名和片号。 |
| `frame_before`、`pts_before` | 穿线判定区间前一侧的帧号和 PTS。 |
| `frame_id`、`pts` | 穿线判定所用当前帧及其 PTS。事件时刻可插值到两帧之间。 |
| `t_clip_s`、`t_project_s`、`t_camera_s` | 事件在片内、项目和相机三种时钟下的秒数。 |
| `in_hour`、`in_camera_hour` | 事件是否分别位于项目小时、相机小时内。首页筛选后者。 |
| `event_id`、`journey_id`、`track_id` | 唯一事件键、跨表车辆行程键、局部跟踪号。 |
| `arm`、`event`、`passage` | 进口方向、断面事件类型、通行通道。upstream 和 upstream_near 为上游断面，stop 为主道停止线过线，bypass 为独立右转通道过线。**stop 事件不代表车辆停过。** passage 通常为 main 或 bypass。 |
| `vehicle_class`、`class_uncertain` | 原判车型和车型是否存疑。 |
| `local_speed_est_kmh` | 断面附近的局部速度估计，千米/小时。它只代表事件附近的速度。 |
| `turn`、`turn_grade`、`exit_arm` | 原判转向、原判证据等级和原判出口。strong 表示较强，linked_or_review 表示依靠关联或待复核，limited 表示有限，unknown 表示未知。 |
| `source`、`human_reviewed`、`review_status` | 事件来源、人工复核标记和复核状态。derived 表示由检测等证据派生。 |
| `lateral_m_est`、`lane_from_median` | 穿线时横向位置估计和从中央分隔带往外数的原始车道号。 |
| `alignment`、`track_quality`、`confidence` | 轨迹与断面预期行驶方向的一致性指标、轨迹质量和识别置信度。alignment 不是角度读数。 |
| `lane` | 整理后的车道编号。原车道缺失时上游程序可按主道数加一归入最外侧，不能视作每帧都确认过车道。 |
| `turn_final`、`exit_final` | 处理后采用的转向和出口。left、through、right、uturn 分别为左转、直行、右转和掉头。记录本身不能证明交通规则允许该行为。 |
| `turn_src`、`turn_method`、`turn_evidence_ref` | 转向证据等级、使用的判定方法及依据信息，如关联事件、帧号或候选轨迹。多条引用可用竖线分隔。 |
| `turn_filled`、`turn_changed_known` | 原方向空缺或未知时是否补判、原有已知方向是否被更改。两者含义不同。 |
| `pool_n`、`local_n`、`prob_scope`、`pool_lane` | 参考池样本总数、相邻约 5 分钟内的参考数、候选源自驶入还是过线、所用参考车道。 |
| `p_left`、`p_through`、`p_right`、`p_uturn` | 同进口同车道条件下左转、直行、右转和掉头各自的分配概率。考虑时刻、横向位置和车型，缺值表示此行未提供概率。 |
| `allocation_weight` | 最终分配方向对应的权重，不是视频检测置信度。 |
| `class_final`、`class_src` | 采用的车型及依据。car、van、truck、bus 分别驱动小客车、厢式车、货车和大巴外观。 |
| `speed_final_kmh`、`speed_src` | 整理后的断面速度及其依据。可包含邻近样本补值，首页连续速度取逐帧轨迹。 |
| `project_motor_state_fit`、`project_cycle`、`camera_cycle` | 旧项目时钟下的主灯状态、项目周期编号和相机周期编号。复核首页灯色时用相机秒查第 10 节信号表。右转仍按独立通道处理。 |
| `gate_time_src`、`gate_time` | 断面时刻的来源等级和项目时钟的可读时间，精确到毫秒。 |
| `route_confidence` | 转向路线的综合可信等级，higher、medium、low 或 statistical，最后一种为统计分配。 |
| `input_role` | 原工程记录用途。upstream_only 为上游输入，validation_only 为放行校核。 |

### 7.2 `motor_entries.csv` 独有的 57 个字段

这张表记录车辆经过选定上游断面的事件。小时内 3,333 条记录中，2,839 条已有原判转向，289 条由轨迹或车道补判，205 条按统计比例分配。后两类都应同时看 `turn_filled` 和 `turn_src`。例如，原已有转向的记录也可能属于 B 类，不能把全部 B 类算成新增补判。

| 字段 | 含义与使用说明 |
|---|---|
| `gate_offset_est_m` | 本事件选用的上游断面距主停止线的估计米数。 |
| `headway_clip_s`、`headway_project_s`、`headway_camera_s` | 同片同进口前后两次驶入的时间差。后两列分别要求两事件都在项目小时或相机小时内，单位秒。 |
| `previous_event_id` | 同片同进口前一次事件的编号，首条通常为空。 |
| `paired_release`、`release_event_id`、`release_frame_id` | 是否配对放行、对应放行事件键和放行帧号。配对事件还可能位于小时之外。 |
| `release_t_clip_s`、`release_project_s`、`release_camera_s` | 放行在本片、项目、相机时钟下的秒数。 |
| `release_lag_s` | 从通过上游断面至通过停止线或让行线的历时，包含行驶和停等。 |
| `release_in_project_hour`、`release_in_camera_hour` | 配对的放行是否分别落在两个时钟的小时窗口内。 |
| `connected_queue_reaches_gate`、`any_visible_stop_beyond_gate`、`queue_n` | 可连接的排队是否已到上游断面、更上游是否可见停车车辆、当时可连成队列的车辆数。缺样本时可为空。 |
| `continuous_positions_and_speeds`、`strict_stop_s` | 位置和速度是否符合连续性要求、从上游至放行的严格口径累计停车秒数。首页优先采用后者。 |
| `route_known`、`route_repeated`、`route_tier`、`route_unassigned` | 是否配对且路线已判、是否有重复观测支持两端、原始路线证据层次、是否尚未分配出口。它们描述补全前的依据。 |
| `class_ready`、`free_demand_verified`、`demand_type` | 车型证据是否可用、是否证实到达未受回堵限制、需求记录类型。断面实见通过量不能直接当作无阻碍需求量。 |
| `gate_ids`、`outlet`、`outlet_gates_n`、`slip_gates_n` | 后续相关断面事件编号、候选出口、出口断面命中数、独立右转通道断面命中数。 |
| `gate_turn`、`near_gate_lane` | 结合进出口断面推断的转向、较近上游断面识别到的车道。 |
| `approach_n`、`forward_m` | 进口分析窗口内位置点数，以及从所选上游断面起向停止线推进的最大距离。 |
| `late_lane`、`late_lateral_m` | 进近末段的估计车道和横向米数，取末尾最多 3 个有效参考点的中位结果。 |
| `lat8_m` | 初过上游断面约 8 米范围内的代表横向位置。优先取前 15 秒内符合范围的末两点中位数，无样本时回用断面横向值。 |
| `stable_fraction`、`lateral_range_m` | 进近点中与末段车道一致的占比、横向位置最大值与最小值之差。 |
| `last_frame`、`max_gap_s` | 该进近分析段最后帧号、相邻参考点最大时间空档。 |
| `stop_duration_s`、`first_stop_clip_s`、`last_stop_end_clip_s` | 停车证据表的累计停时、首次停车开始和最后一次停车结束的片内秒数。多次停车不能直接用末减初算累计停时。 |
| `has_continuous_positions`、`stopped_threshold_est_mps`、`minimum_bout_s` | 停车证据中位置是否连续、判低速阈值和一次停车需持续的最短秒数，本版常用 0.5 m/s 与 1 秒。 |
| `stop_final_s`、`lag_final_s`、`stop_src`、`lag_src` | 上游处理工程整理或补全后的累计停时、断面间历时及两者的来源。首页没有把统计补出的停时直接强加到画面。 |
| `delay_proxy_s`、`free_reference_kmh` | 延误代理值与自由流参考速度。参考速度取相关无停车样本速度的第 85 百分位。用总历时减参考行驶时长，负值按零计。 |
| `speed_reference_src`、`delay_src`、`donor_events` | 参考速度和延误的来源，以及为缺失停时提供估算依据的事件编号列表。 |
| `release_est_project_s` | 驶入项目秒加整理后历时所得的预计放行秒数。实有过线事件优先查放行表。 |

### 7.3 `motor_releases.csv` 独有的 20 个字段

过线表记录主道停止线和独立右转通道过线。首页用 `turn_method`、`union_exit_journey` 等寻找出口续段，核对同片、时间间隔、车型、颜色、位移、方向及右转过街冲突。84 个候选中有 58 段通过检查。另有 29 条只在其他断面找到证据的轨迹按位置补估穿线时刻，两种处理均不增加过线统计。

| 字段 | 含义与使用说明 |
|---|---|
| `known_turn`、`turn_evidence` | 原转向是否已判、支持判定的证据类型，如同时观测到进出口。 |
| `route_max_gap_s`、`n_exit_gates` | 推断路线内最大的观测间隔、支持出口的断面数。 |
| `exit_frame`、`exit_track_id`、`exit_t_clip_s` | 出口证据对应的帧号、原始跟踪号和驶出片内时刻。出口跟踪号可能因换号而改变。 |
| `direct_speed_sample`、`journey_speed_est_kmh` | 是否符合上下游测速样本条件、断面间估计行程速度，包含停车影响。 |
| `repeated_in`、`consistent_ends` | 互补帧中是否再次发现进口放行、互补轮次是否同时支持进口、出口和转向。 |
| `turn_strict`、`turn_union`、`union_added` | 要求两端重复支持的严格转向、合并证据后的备选转向、合并结果是否相对主判新增。 |
| `with_context`、`with_dense` | 加入下游上下文后的宽口径判定、加入加密局部检查后的备选判定。 |
| `evidence`、`primary_outlet_journey`、`local_id` | 局部补查的证据说明、主识别出口行程标识、加密局部跟踪编号。 |
| `union_exit_journey` | 合并证据给出的出口行程标识。仅当候选未被别车占用、同片且各项核对通过时，才把另一条轨迹接回。 |

<a id="trips"></a>
## 8. 行人主路过街 · `trips.csv`

**来源**　TrafficVision 根据人员轨迹与等候区、路缘、两侧断面、安全岛和对岸的相交关系，形成每段主横道过街记录。一个人从路缘经安全岛走到对岸算一段，另过右转通道单列。`E_NS` 表示东侧从北往南，`N_WE` 表示北侧从西往东。NE、SE、SW、NW 依次为东北、东南、西南、西北路角。

**首页用法**　按 `journey_id` 查找轨迹，取 `start_frame` 到 `end_frame` 含端点的观测，再按片段与相机小时裁剪。至少保留两个点才形成一段。155 行中有 154 段进入回放。`direction` 选定横道和走向，画面进度由轨迹位置投影到横道中心线得到。下面的等待时间、平均步速和样本资格可用于复核，首页没有把整段平均速度当作逐帧速度。

### 身份与可见性

| 字段 | 含义与使用说明 |
|---|---|
| `trip_id`、`journey_id` | 主横道过街段编号、对应的人员轨迹行程标识。一条行程可以关联多个阶段。 |
| `source_file`、`clip_id` | 来源视频名与片号。 |
| `direction`、`origin`、`destination` | 过街方向码、出发路角和到达路角。 |
| `raw_track_ids` | 原跟踪编号，出现加号时表示该行程涉及多个跟踪段。 |
| `start_frame`、`end_frame` | 本段可用证据的起止帧。片段可能从等候阶段开始，也可能只拍到半程。 |
| `arrival_status` | 到达的可见状态。observed_entry 为观测到进区，left_at_clip、left_at_track 为片首或轨迹起点已出现，weak_or_gap 为证据弱或断档，missing_approach、not_seen 等提示缺少到达依据。 |
| `left_censored`、`right_censored` | 记录左端即开头、右端即结尾是否被截断。与往左或往右走无关。 |
| `quality_flag`、`linked`、`fast_on_foot_ai`、`max_gap_s` | 主要质量提示、是否接续过轨迹、AI 复看后保留的快走或跑步提示、相邻观测最大空档秒数。 |
| `source`、`human_reviewed`、`review_status` | 来源、是否人工复核、当前复核状态。存在尚未解决的候选记录。 |

### 过街顺序及时间

以下每对字段中，`_s` 为该事件在本片内的秒数，`_frame` 为相应的原视频帧号。这里的 screen 指分析断面。

| 字段 | 含义与使用说明 |
|---|---|
| `arrival_s`、`arrival_frame` | 进入等候区。 |
| `curb_start_s`、`curb_start_frame` | 从路缘开始进入横道。 |
| `first_screen_s`、`first_screen_frame` | 通过沿行走方向的第一处分析断面。 |
| `island_entry_s`、`island_entry_frame` | 进入中央安全岛。 |
| `island_exit_s`、`island_exit_frame` | 离开安全岛，继续通过另一半幅。 |
| `second_screen_s`、`second_screen_frame` | 通过第二处分析断面。 |
| `finish_s`、`finish_frame` | 到达对岸。 |

### 停等、岛上行为与步速

| 字段 | 含义与使用说明 |
|---|---|
| `wait_sample`、`wait_start_s`、`wait_last_stop_end_s` | 是否具备常规等待样本资格、首次有效停等开始和最后一次停等结束的片内时刻。 |
| `arrival_to_start_s`、`wait_stopped_s`、`wait_moving_s` | 进入等候区至路缘起步的总历时、其中停住的累计时长、仍在移动的时长。 |
| `visible_stop_lower_bound_s` | 可见证据支持的最短停等时间。若进入画面时已在等待，实际可能更长。 |
| `first_half_s`、`second_half_s` | 先走和后走的半幅历时，次序按行人运动方向划分。 |
| `full_crossing`、`full_time_s` | 是否具有完整过街链、路缘起步至到岸总时长，包含岛上停等。 |
| `through_minus_island_stop_s`、`stopped_in_crossing_s`、`walking_time_s` | 全程仅扣除岛上停留后的时长、过街全程内累计停留时长、扣除全部停留的实际行走时长，均以秒计。 |
| `length_est_m` | 该主横道的估计过街长度，单位米。 |
| `island_sample`、`island_behavior` | 是否具备在岛行为样本资格、岛上行为。continuous 表示连续通过，wait_then_resume 表示停等后再走，unknown 表示无法判断。 |
| `island_elapsed_s`、`island_stopped_s`、`island_moving_s` | 从进岛到出岛的总历时、岛上停留时长、岛上移动时长。 |
| `speed_sample`、`overall_speed_est_mps`、`walking_speed_est_mps` | 是否可作常规全程速度样本、按全程总时间算的平均速度、扣除停留后的平均行走速度。 |

### 统计归窗与运动连续性

| 字段 | 含义与使用说明 |
|---|---|
| `wait_event_id`、`wait_in_project_hour`、`wait_in_camera_hour` | 等待按路缘起步事件归窗，分别为事件编号和是否落入项目、相机小时。 |
| `crossing_event_id`、`crossing_in_project_hour`、`crossing_in_camera_hour` | 全程过街按到岸归窗，依次为到岸事件编号、项目与相机小时标志。 |
| `island_event_id`、`island_in_project_hour`、`island_in_camera_hour` | 在岛行为按离岛归窗，依次为离岛事件编号、项目与相机小时标志。 |
| `wait_motion_ready`、`wait_motion_alt_ready` | 等待阶段是否通过主轮、加入额外位置后的运动连续性检查。 |
| `speed_motion_ready`、`speed_motion_alt_ready` | 测速阶段是否通过主轮、加入额外位置后的运动连续性检查。 |
| `island_motion_ready`、`island_motion_alt_ready` | 在岛阶段是否通过主轮、加入额外位置后的运动连续性检查。 |

<a id="slips"></a>
## 9. 行人横穿独立右转道 · `slip_walks.csv`

**来源**　上游工程从右转通道的人行断面、路缘和离开记录提取事件，`code/demand.py` 关联相邻主横道，保留原有时间和估计时间。文件有 169 行，首页裁剪后保留 164 段。

**首页用法**　按 `journey_id` 和片内起止时间取人员轨迹，用 `direction` 决定过街方向。沿轨迹的累计位移除以该段总位移，得到已走过的比例，再映射到独立右转道上的横道。端点来自 C 类估算时加上补估标志。车辆出口接续还会检查相应通道是否有行人过街，避免把有冲突的候选段硬接到车上。该检查不能证明驾驶人当时因何停车。

| 字段 | 含义与使用说明 |
|---|---|
| `person_key`、`associated_leg_id` | 归组用人员标识、关联的主横道段编号。无主路关联时段编号可为空。 |
| `slip_id`、`journey_id` | 本次右转道横穿事件编号、回查逐帧人员轨迹的键。 |
| `direction`、`arm` | 通道与行走方向、通道所属进口。to_corner 表示向路角一侧，to_sidewalk 表示向外侧人行道。 |
| `clip_id`、`frame_id`、`pts` | 片号、穿过分析断面的参考帧、该帧的显示时间戳。 |
| `original_curb_s`、`original_clear_s` | 原记录中进入与离开右转道横道的片内时刻，可缺失。 |
| `screen_project_s`、`screen_camera_s` | 走过分析断面的项目秒、相机秒，区别于横穿起止时刻。 |
| `start_clip_s`、`end_clip_s` | 整理后横穿的起止片内秒。首页将 A 片减 54 秒、B 片加 3,051 秒，再按相机时间筛选轨迹点。 |
| `start_src`、`end_src` | 起点和终点各自的时间证据等级。端点不全时可结合断面时间、横穿距离和可见位置补估。 |
| `speed_mps`、`speed_src` | 横穿平均速度及依据。两端齐全时由长度除以历时估算，否则上游程序采用 1.35 m/s 先验。 |
| `sim_speed_mps` | 上游仿真准备时限在 0.88 至 1.95 m/s 内的步速，可参与缺失端点估算。首页逐帧步速仍来自人员轨迹。 |
| `in_hour`、`in_camera_hour` | 断面事件分别是否位于项目小时、相机小时内。回放实际取轨迹时间窗与片段范围的交集。 |
| `joined`、`resolved_link` | 是否已关联主过街段、上游关联是否双向唯一匹配。两列的判断条件不同。 |
| `human_reviewed` | 是否完成人工复核。 |

<a id="signals"></a>
## 10. 信号配时 · `signals_fit.csv`

**来源**　根据视频中可辨认的东侧灯色变化时刻和调查配时图，选取配时轮次并调整周期长度，生成相机时钟下的时段表。上游工程把来源标为 `estimated`。这份表可说明首页为什么在某个时间显示绿灯，无法单独证明现场每一个灯头当时的真实状态。

**首页用法**　生成脚本检查每段录像的有效区间。M18 在 2,956.273333 秒结束，M19 在 3,051 秒开始，缺测区间没有信号记录。用 `phase_arm`、`phase_light` 控制机动车相位，按行人许可生成八个半幅状态。相邻行若只改变了行人许可，机动车灯色和方向都相同，倒计时合并到同一机动车相位末尾，但不跨越缺测区间。车辆按视频轨迹行进，灯色不会重新计算车流。

| 字段 | 含义与使用说明 |
|---|---|
| `cycle_id`、`clock`、`clip_id` | 周期编号、时钟口径和对应视频片号。本表使用 camera。 |
| `start_s`、`end_s`、`duration_s` | 该灯态区间的相机开始秒、结束秒和持续时长。一个周期分多行。 |
| `clip_start_s`、`clip_end_s` | 同一时段在各自视频内的起止秒。 |
| `plan_used`、`period_scale` | 采用的调查配时轮次和对原计划周期长度的缩放倍数。1 表示不缩放。 |
| `phase_arm`、`phase_light` | 当前放行或切换对应的进口和阶段。green 为绿灯、yellow 为黄灯、all_red 为全红清空。全红时不能把 phase_arm 解读成正在放行。 |
| `motor_W`、`motor_E`、`motor_S`、`motor_N` | 西、东、南、北各进口的主路机动车灯色，可逐方向交叉核对。 |
| `ped_E`、`ped_W` | 东、西两侧行人许可。permitted 为许可，closed 为关闭。首页将每侧值同时用于该侧两半幅。 |
| `ped_S_in`、`ped_S_out` | 南侧进口半幅和出口半幅的行人许可，分别保留。 |
| `ped_N_in`、`ped_N_out` | 北侧进口半幅和出口半幅的行人许可，分别保留。in、out 表示横跨哪一侧车道。 |
| `independent_right` | 独立右转规则。yield_uncontrolled 表示无独立右转信号、需礼让，不能按主路红灯直接推定右转车停车。 |
| `timing_source` | 拟合方法。observed_east_edge_plus_chart_estimate 表示东侧变灯观测结合配时图估计。 |
| `source`、`review_status`、`human_reviewed` | 时表来源、复核状态及是否人工复核。本版为估计值、候选状态、未人工核定。 |

<a id="build"></a>
## 11. 这 10 份数据怎样变成首页画面

| 步骤 | 输入与处理 | 用户看到的结果 |
|---|---|---|
| 1. 确定路口 | 道路几何与标定给出平面比例、车道功能和路面参照。网页代码建立统一车道中心线与右转弧线 | 四个进口、停止线、斑马线、安全岛和独立右转通道 |
| 2. 选择目标 | 从两张机动车事件表取标识并集，从两张过街表取人员标识与时间窗，关联两份 Parquet | 哪些车和人出现、何时出现、来自哪个方向 |
| 3. 对齐道路 | 机动车用稀疏位置表校准纵向距离与横移，行人按横道、岛和路缘映射。详情卡独立保留地面估计坐标 | 车辆进出口、转弯、换道和行人分段过街 |
| 4. 检查断点与停车 | 筛选同片出口候选，找回 242 段行人过街前后记录。向外查找遇到大于 1.5 秒的空档会截断。没有可靠后续证据时保留断点 | 尽量延续可见行程，仍可能有目标在场景中途消失 |
| 5. 同步灯色 | 将拟合时段和人车轨迹放在同一相机时间轴上 | 灯色、行人许可、倒计时与进度条同步 |
| 6. 提取关键帧 | 保留轨迹端点、质量变化、转弯和速度变化较大的位置。本版网页回放共 1,095,075 个关键帧 | 拖动、倍速及倒退时都可从相同时间重建画面 |

### 详情卡里的数值从哪里来

| 显示内容 | 计算方法与限制 |
|---|---|
| 速度、近时速度曲线 | 行驶时显示视频估计值。车辆静止时，速度、加速度及速度曲线归零，原始识别值仍保留在数据表中 |
| 加速度 | 在当前时刻前后各约 0.5 秒的有效速度点上拟合速度随时间变化的斜率，单位 m/s²。证据不足时不显示 |
| 行进方位与外观朝向 | 详情卡用视频方位估计，低速时会隐藏。三维模型朝向依据绘制路径的切线方向计算，两者可有偏差 |
| 东向 X、北向 Y | 来自标定坐标。场景位置另做道路对齐和平滑，不能逐像素对照详情卡 |
| 车距和排队 | 对同进口同车道可见车辆按距线距离排序，结合模型车长估计间距。显示值受投影和车型尺寸影响 |
| 停车 | 过线前优先使用严格停车记录，缺失时用持续低速与位移估计。过线后另估计在路口内的可见停车，统计到驶出路口为止。过线前记录为零的车辆也可能在路口内停车。原始 `strict_stop_s` 仅覆盖上游断面至过线区间 |
| 车轮滚动、前轮转向 | 按绘制路程、车型轮径、轴距及路径曲率估计。视频没有直接测量方向盘角度和轮胎转数 |

**如何解释误差**　视频中的遮挡、车顶与地面位置偏差、换号、漏检和车道投影都可能造成车辆重叠、速度突变或行程中断。显示重叠不等于发生碰撞，停车与行人同时出现也不能证明礼让原因。若要核实个例，应回到对应片号、帧号和原画面。

### 在网站项目中追溯实现

下列路径相对于网站项目根目录，均为实现或生成物，不在这 10 个输入文件内。

- `survey/friday/evidence.py` 读取来源文件、时钟、信号和运动估计。`survey/friday/build.py` 选取对象、汇总统计并生成回放。
- `survey/friday/projection.py`、`registration.py`、`outlets.py` 处理道路投影、进口校准与出口车道。`continuity.py` 和 `stopping.py` 处理接续与停车。
- `survey/friday/pack.py` 压缩关键帧。生成的 `survey/friday/video.json.gz` 内含对象、轨迹、信号、统计和输入文件 SHA-256 摘要。网页构建时使用这份回放，浏览器无需直接读取两份大型 Parquet。
- `src/friday/replay.ts` 在相邻关键帧间对位置做三次插值，读取速度、队列和灯色。`src/intersection/roads.ts`、`renderer.ts`、`wheels.ts` 分别提供道路布局、场景绘制和车轮运动。
- 数据来自项目留存的 TrafficVision L5 周五输入。字段解释另对照上游工程 `TrafficVision_L5_Friday_SUMO_v2` 中的 `source/friday/dictionary.csv`、`docs/数据字典.md`、`docs/方法与局限.md`、`code/motor.py` 和 `code/demand.py`。上游工程也为 SUMO 准备数据，所以表里会出现仿真专用列。

### 只读核查示例

在本文件夹根目录用 DuckDB 执行以下 SQL。第一条查看货车原轨迹和出口接续段的时间范围，第二条查看行人示例时刻的信号，第三条核对各进口的驶入和过线数量。查询不会修改数据。

```sql
SELECT journey_id, MIN(t_camera_s) AS first_s, MAX(t_camera_s) AS last_s,
       COUNT(*) AS samples
FROM read_parquet('02 机动车/vehicle_tracks.parquet')
WHERE in_camera_hour AND journey_id IN ('L5A-V007150', 'L5A-V007151')
GROUP BY journey_id
ORDER BY journey_id;

SELECT cycle_id, start_s, end_s, phase_arm, phase_light, ped_E
FROM read_csv_auto('04 信号配时/signals_fit.csv')
WHERE clock = 'camera' AND start_s <= 11 AND 11 < end_s;

SELECT arm, COUNT(*) FILTER (WHERE kind = 'entry') AS entries,
       COUNT(*) FILTER (WHERE kind = 'release') AS releases
FROM (
  SELECT arm, 'entry' AS kind FROM read_csv_auto('02 机动车/motor_entries.csv') WHERE in_camera_hour
  UNION ALL
  SELECT arm, 'release' AS kind FROM read_csv_auto('02 机动车/motor_releases.csv') WHERE in_camera_hour
)
GROUP BY arm ORDER BY arm;
```

本版查询结果中，货车两段分别有 216 和 200 个采样点。第一段止于 1,908.870 秒，下一段始于 1,908.953 秒。第 11 秒对应 M01 周期，南进口为绿灯，东侧行人许可为 `permitted`。拟合的许可状态只作对照。

按驶入和过线分别计数，东进口 1,237 / 1,186，南进口 696 / 752，西进口 920 / 904，北进口 480 / 473。全路口共 3,333 次驶入、3,315 次过线。

如需重新生成网页，请在完整网站项目中按本文开头的原相对路径核对输入，使用项目 README 指定的 Node.js、Python 环境和依赖，再依次运行 `npm run tracks:friday`、`npm test`、`npm run build`。只阅读或分析本文件夹时无需构建网站。
