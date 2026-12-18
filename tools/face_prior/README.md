# PlastiCraft 三维面部生成与形变研究版

基线为 psknlr/PlasticSurgeryAgent 的 3e7fd7a855af65284b8111821ff80325f020a199。[合成人脸实验室](https://plasti.impf.ai/static/facefit/generator.html) 支持在浏览器本机生成人脸表面和预览形变。[三维采集页](https://plasti.impf.ai/) 的统计先验默认关闭，临床工作站和证据分级保持不变。

## 训练方法

1. 输入限定为 [男性合成库](https://github.com/research-digitized-rhinoplasty/3D-face-morph-dataset-male/tree/c3417d0f71b3c37444f77085f0715bf0700333b6) 和 [女性合成库](https://github.com/research-digitized-rhinoplasty/3D-face-morph-dataset-female/tree/804bbf72a0e377c1175a6a38fd1f833242b775b3)。两仓均附 Apache-2.0。使用几何及文件中的类别标识，未采用可能错位的手工标志点或任何真实患者资料。改动包括几何配准、降维和形变回归。上游研究见 [Topsakal 等，2024](https://doi.org/10.1089/fpsam.2023.0030)。
2. archives.json 固定 20 个压缩包的 SHA-256。每包有一个底模和 47 个变体。外层另附的底模不再计数。male-47 中九个较高强度样本和单位强度样本重复，去掉重复高强度文件。受冲突影响的单位强度几何仍保留，标签存在不确定性。整体按头宽归一化，同时解决 female-28 的两倍尺度差异。
3. 用鼻部最前点作起点，将每个底模通过稳健的点到面 ICP 和拉普拉斯正则配准至 MediaPipe 的 468 点控制网格，再从同拓扑的组内顶点差插值得到 13 类形变。控制点由算法对应，未经逐点解剖核验。
4. 仅用 16 个训练底模学习均值和 10 个主成分。每个形变类别按源文件名义振幅做过原点最小二乘拟合，再对每个底模的回归系数等权平均。剩余 4 个身份 female-29、female-40、male-32、male-39 与其所有变体仅用于测试。训练 759 个网格，测试 192 个网格。不能将变体数当作独立受试者数。
5. 浏览器可用固定种子从截断的高斯系数采样。对采集照片，可选用多视角可见射线估计有界系数，结合原有非参数残差。先验拟合必须保留原来的有效机位，且拟合照的中位重投影误差不增加，否则使用原结果。此规则不能保证真实的三维误差下降。
6. 预览开放 6 个方向，调整时保持初始网格不变。在整条插值路径上检查三角面的投影面积，发现翻折或过度压缩会同步缩小幅度。它不检查所有全局自交，也不模拟皮肤、软骨、骨骼或愈合的力学机制。主 GLB 保留初始几何，单独导出的 OBJ 标注模拟属性、无物理单位和实际控制比例。

## 可复现的执行方式

在项目根目录执行。以 Python 3.12、NumPy 2.3.5、SciPy 1.17.0 和 Node.js 24 测试。以下训练和生成控制网格不依赖 GPU。机器和线性代数库差异可能导致很小的浮点或主成分符号差异。

```sh
python -m pip install numpy==2.3.5 scipy==1.17.0
python tools/face_prior/train.py ../local_data/23_synthetic
node tools/face_prior/evaluate.mjs var/face-prior/test.json var/face-prior/benchmark.json
python tools/face_prior/prepare.py ../local_data/23_synthetic var/face-prior/synthetic_468.npz --jobs 2
```

训练命令会写入 web/facefit/shape_prior.json。使用 --output 指定新文件可以保留原始权重。示例输入目录下必须有 male/morphed-3D 和 female/morphed-3D，两套压缩包保持原貌即可。程序只读取这些压缩包，无需在本机执行任何数据仓库的第三方脚本。

若已按公开使用范围取得 AST-Face，可运行本机几何压力测试。它只读入中性面部，在临时目录生成模拟相机输入，最终仅保存聚合误差。

```sh
python tools/face_prior/check_external.py ../local_data/11_ast/public/ASTFace_Public.zip var/face-prior/external.json
```

若配有离线版预览程序、OpenCV、Playwright 和 Chromium，可复测单个公开头模的三个独立视角。

```sh
python tools/face_prior/replay_check.py ../PlastiCraft_Offline/preview.py
```

完整仓库可执行以下命令构建浏览器版。离线版已包含全部带校验值的运行依赖。指定新输出目录，不要直接覆盖原文件。

```sh
python tools/build_browser.py --assets ../PlastiCraft_Offline/site/static/facefit --out dist-research
node --test demo/js/*.test.mjs deploy/cloudflare/test/*.test.mjs
```

## 解释指标

evaluate.mjs 通过已配准的网格模拟 -35°、0° 和 35° 的三个视角，按固定随机序列向二维点叠加 0、2、5 像素标准差的高斯噪声，约 1.8% 的点使用六倍标准差。归一化误差为 468 个点的三维欧氏距离均值除以参考网格第 33 点至 263 点的距离，再乘 100%。鼻区按模板前突且位于面中部的顶点粗略定义。P90 是单个网格平均误差的第 90 百分位。没有物理尺度，不能换算成临床毫米精度。

重建测试的参考面和输入都依赖同一套配准，可能高估泛化表现。合成集的四个测试身份和一套示例头模均不足以支持人群结论。形变预测只比较程序化变形与学习所得的位移场，未对真实术后效果做评价。不得把模拟预览当作诊疗依据。
