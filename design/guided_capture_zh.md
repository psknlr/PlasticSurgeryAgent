# PlastiCraft 中文引导拍摄与面部重建

此工具为一位操作者和一位受拍者开设一个临时访问会话。界面在电脑或手机浏览器运行，承载 Python 服务的工作站负责关键点检测和重建。访问链接含随机密钥。模型可旋转查看，只包含开放面部外表面。禁止据此选择术式、设计假体或承诺效果。

## 运行

在隔离的 Linux x86-64 工作站上进入项目根目录。测试使用 Python 3.12、OpenCV contrib、pycolmap、MediaPipe、FastAPI 0.141.1 和 uvicorn 0.52.1。Debian 系统需能加载 libgl1、libglib2.0-0、libegl1 及 libgles2。初次安装与模型下载需要联网。后续采集无需第三方在线服务。

```bash
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install --require-hashes -r deploy/requirements-twin.txt
python -m pip install fastapi==0.141.1 uvicorn==0.52.1
python -m plasticraft.twin fetch-models
python -m plasticraft.twin.station --out "$HOME/PlastiCraft-private"
```

运行后打开终端输出的完整链接。默认仅监听 127.0.0.1，电脑浏览器可调用本机摄像头或逐张选择手机原图。若需在手机上直接拍摄，指定可信局域网内工作站的私有 IPv4 地址和一套手机信任的 HTTPS 证书。以下地址及文件名仅作示例，证书的 SAN 应覆盖该地址。可用 `--kit-pdf` 添加拍摄指南 PDF。无 PDF 时使用[标定卡原图](../plasticraft/api/static/kit/plasticraft-capture-kit.svg)。

```bash
python -m plasticraft.twin.station --out "$HOME/PlastiCraft-private" \
  --host 192.168.1.20 --cert /path/to/fullchain.pem --key /path/to/private.pem
```

- 不要把工作站链接、照片或输出目录发布在共享演示站。避免转发含密钥的浏览器历史记录。服务仅面向受控设备，不提供多人账号、医院病历归档或跨会话访问控制。
- 通过授权后，预览抽帧发给当前工作站分析，不写入照片目录。通过检查的正式照片、计算缓存、核验图、工作日志及模型保存在本机。关闭浏览器会释放相机。停止服务会使访问链接失效，**不会删除磁盘副本**。按授权范围保留或清理本机目录及下载副本。
- 链接在本次进程存活期间有效。刷新可读回当前进度。停止进程后重新启动会创建新会话。已有完整清单可以通过 `python -m plasticraft.twin run CAPTURE --out NEW_OUTPUT` 重算。只使用自己控制的私有缓存目录。
- 显式开启 `--apex-consensus` 才会试用侧貌轮廓补强。常规使用保持关闭。测量与研究工作请单独保存默认版及实验版。该补强只作用于推断的鼻尖顶点。在一组合成基准采集上，当前版本的鼻尖已为实测，开启后没有改动任何顶点（报告记录 `apex_already_measured`），11 个输出文件与默认版逐字节一致。
- `python -m plasticraft.twin run … --hold-landmarks` 是另一项实验选项，工作站不提供此开关。它在拟合结束时固定各顶点沿曲面的位置：合成基准上重复采集之间的距离更稳定，表面误差略有增加，眼部报告的弦长减少（见 [photo_to_twin.md 5.3](photo_to_twin.md#53-template-and-fit)）。默认版与实验版分开保存，重复性比较只在同一种构建方式之间进行。

## 从拍摄到验收

1. 按实际大小打印，核对横、竖 100 mm 刻度。固定 ChArUco 标定卡与独立检验条，检验条两标记中心距为 120 mm。头、标定卡和检验条之间的相对位置全程不变。两件若同批打印且具有共同缩放误差，计算机检验可能同时通过，仍须用实体尺复核。
2. 受拍者坐直，面部放松，目光固定或始终轻闭，避免说话。固定后置镜头与焦段，保持约 45–70 cm 拍摄距离，使用均匀的散射光。关闭美颜、镜像、人像虚化和动态变焦。使用原始相机画面，避免屏幕翻拍。
3. 每圈 12 位，方位角从受拍者右侧 −78° 到左侧 +78°。先低位 −16°，再平视 +4° 反向，最后高位 +24°。拍摄者围绕静止面部平移，避免只在原地转手机。近侧面定位困难时，可往正面移回小角度并手动试拍。
4. 另拍三张核验照。正面约 0° / +10°、左斜面约 +41° / −7°、右侧面约 −74° / +12°。核验照只在拟合完成后用于定位与核验，不能替代训练机位。
5. 自动拍摄默认开启，可随时关闭。连续至少 3 个合格样本、跨度至少 500 ms、三个角度各自变化不超过 3° 才触发。已有照片的机位只能手动重拍；同一机位连续两次未通过后改为手动，换机位或重新打开开关即恢复。曝光、相机切换和拍摄动作可能使最终帧变化，服务对正式照片重新检查。手动试拍不能绕过校验。实时估计不承担毫米标定。
6. 建模后在三维页查看形状来源和纹理来源。观察鼻底、两侧鼻翼、唇缘及下颌。若需要补拍，返回拍摄页选择对应机位。保持原姿势与摄影条件才适合补拍。人或标定物已移动时，请重新开一组。成功换片会使旧模型下载链接失效，原结果仍位于各自的本地目录。

## 三轮检查

| 环节 | 计算内容 | 未通过时 |
|---|---|---|
| 单张 | MediaPipe 与稳健 PnP 估计相对方位，检查多人、裁切、倾斜、曝光、模糊。识别标记并检查重复图、同尺寸、相邻机位是否近于 3° | 提示下一步动作。无需保存拒绝的画面 |
| 整组 | 目标 36 张。至少 30 张拟合、每圈至少 9 张、三张独立核验、左右低位近鼻底、各圈无连续空档。拟合照至少 4 张出现 8 个标定角点，至少 3 张看清检验条两端 | 按机位号提示补拍。对焦参考只由拟合照计算 |
| 解算后 | COLMAP 求出实际机位，按拟合的面部坐标系计算角度。至少 20 个间隔 ≥6° 的方向，各层 ≥5 个，检查正面、双侧斜面、平视侧面、低位跨中线视差及层内最大空档 | 保留可查看模型，覆盖不合格强制降至 C 级，给出缺失位置。核验照片和手机自报角度不计入覆盖 |

几何始于可见特征点三角化与固定拓扑拟合，随后多视角光度细化、曲面检查、纹理融合与独立核验。全局内部 A 级仍需局部支持才能读取研究距离。鼻尖单独核对低位左右至少 70° 的机位、前向极点、模板点及极点 3 mm 内的直接支持比例。条件不足时，鼻根至鼻尖和鼻下至鼻尖两项距离关闭，工作台同时限制鼻区自由取点。鼻翼宽度依赖另一组端点，另行判断。这些阈值是工程选择，尚无临床验收依据。

实验性的双侧轮廓补强需要每侧至少两个相互分离的侧貌视角，检查边缘强度、两侧偏移、拟议修正后的轮廓残差和翻面风险。它只尝试处理有一致外扩证据的低估，不校正所有方向偏差。任何改动限于推断点且上限为 1 mm。背景边缘可能干扰，因此不提升测量置信度。

## 复核与研究

```bash
python -m plasticraft.twin.bench --out bench52 --seed 52 --scenario tripod
python -m plasticraft.twin run bench52/capture --out baseline52 --truth bench52/truth
python -m plasticraft.twin run bench52/capture --out experiment52 --work baseline52/_work --truth bench52/truth --apex-consensus
python -m plasticraft.twin compare run1 run2 run3 --out repeatability.json
```

运行合成渲染需要 Node、Playwright 和 Chromium。共用工作目录只适用于相同输入的受控串行对照。重复性比较须使用同一受拍者的独立采集组，不能把同一组照片重复计算当成复测。卡片核验误差、重投影误差、贴图覆盖率都是不同量。单次全脸点到表面距离不等于解剖点定位精度。

既有项目中，[COLMAP](https://colmap.github.io/tutorial.html) 支持相机求解与稀疏重建，[OpenCV ChArUco](https://docs.opencv.org/4.x/df/d4a/tutorial_charuco_detection.html) 支持标定，[MediaPipe](https://ai.google.dev/edge/mediapipe/solutions/vision/face_landmarker/python) 支持关键点与引导。[STFR](https://github.com/yxuhan/STFR) 和 [UVFaceFusion](https://github.com/grignarder/UVFaceFusion) 提供固定拓扑与多视角融合的比较思路，此版本未加载其代码或权重。两条路径比较时需统一原片、视角和评估区域，独立报告失败率及局部偏差。

验证真人精度需要独立的三维参考扫描、多人重复标注和分设备测试，尤其检查深凹、鼻孔缘和唇周。参阅[手机三维面扫综述](https://pubmed.ncbi.nlm.nih.gov/38831068/)。
