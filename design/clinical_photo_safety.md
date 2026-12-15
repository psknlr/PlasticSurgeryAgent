# 鼻整形照片评估与风险分流复核

本次复核采用合成病例、构造坐标和中英文测试句。R1 工作台的点位仍来自合成图形与模拟标注。离线研究入口使用两名标注者提供的坐标。两者都不能验证手机三维重建的患者级误差，也不能依据外观判定通气、鼻中隔状态或手术适应证。

## 术前与术后

- 离线病史按缺项每次最多询问两项。除目标、期望、呼吸和修复史外，单独记录睡眠呼吸暂停、出血史、长期鼻用血管收缩剂和外貌相关心理评估史。提问用于补全病史，不能替代睡眠评估、心理筛查或鼻腔检查。依据为 [AAO-HNSF 鼻整形临床实践指南摘要，2017](https://pubmed.ncbi.nlm.nih.gov/28145848/)。
- 鼻部术后出现进行性鼻塞，尤其伴疼痛加重时，提示尽快由手术团队紧急评估。单独的短期轻度鼻塞不会触发这条规则。依据为 [Royal Cornwall Hospitals 鼻中隔鼻整形术患者说明，第 3 页](https://doclibrary-rcht.cornwall.nhs.uk/DocumentsLibrary/RoyalCornwallHospitalsTrust/PatientInformation/EarNoseAndThroat/RCHT1961Septorhinoplasty.pdf) 和 [NHS 鼻整形术后恢复说明](https://www.nhs.uk/tests-and-treatments/cosmetic-procedures/cosmetic-surgery/nose-reshaping-rhinoplasty/)。
- 填充注射相关的异常疼痛或皮肤变白、变灰、变蓝，以及突发视力变化、言语异常等，触发紧急提示。测试覆盖了中文、英文、否定、转折、长消息和与效果图请求混合的部分表达。依据为 [FDA 皮肤填充剂安全提示](https://www.fda.gov/medical-devices/aesthetic-cosmetic-devices/dermal-fillers-soft-tissue-fillers)、[CDC 卒中症状](https://www.cdc.gov/stroke/signs-symptoms/index.html) 和 [国家卫生健康委《脑血管病防治指南（2024年版）》](https://www.nhc.gov.cn/ylyjs/zcwj/202412/ba037e931fff4870930f65ff667ea9ed/files/1736390751587_80714.pdf)。

风险分流使用文本规则。不同消息之间的症状演变、既往史、否定范围、时间关系和方言仍可能误判。系统只模拟报警，不能保证通知送达。出现紧急情况时不应等待模型、图像处理或模拟回执。

## 二维测量

| 检查点 | 实现及解释 |
|---|---|
| 视角、镜像与标尺 | 正位和基底位要求明确未镜像。侧位须确认侧别，跨时点限同侧。毫米值要求来源记录中的同平面比例尺与传入值一致。合成病例绘制标尺默认为面内，显式声明不共面时仍拒测。 |
| Goode 鼻尖投射比 | 侧位以鼻根点 n 到鼻翼沟 ac 的直线为基准，取鼻尖 prn 至基准线的垂距，除以 n 至 prn 的距离。测量工具使用叉积，复核器用点积计算垂足，工作台显示同一几何构造。 |
| 符号与方向 | 独立复核保留鼻小柱偏角的符号并核对变化量。鼻尖偏移、鼻小柱偏角和鼻背偏移等有符号变化交由医生解读，患者文案不会把数值增大直接写成偏离程度增大。 |
| 异常点与配准 | 依赖缺失点、重合点、图外点或无效鼻孔轮廓的指标单独拒测。平面配准缺少完整稳定锚点、锚点重合或阶段倒置时不报告术前术后差值。 |

Goode 比值采用文献中的直角三角形构造。鼻根点 n 为 (0,0)、鼻翼沟 ac 为 (0,7)、鼻尖 prn 为 (3,4) 时，垂足在 (0,4)，比值为 3/5。旧算法直接使用 ac 到 prn 的斜距，得到约 0.8485。这个构造案例验证公式，不代表真实患者的误差。该比值会受鼻根点选择和拍摄姿态影响，也不能作为个体美学目标。参见 [The Tripod Concept of the Upper Nasal Third](https://pmc.ncbi.nlm.nih.gov/articles/PMC6813593/) 及 [JAMA Otolaryngology 关于鼻尖投射与旋转的研究](https://jamanetwork.com/journals/jamaotolaryngology/fullarticle/2541396)。

两次标注与蒙特卡洛扰动只反映所设的点位噪声，未覆盖视角畸变、面部表情、软组织水肿、设备差异或标尺面偏移。可检出差异与临床重要差异需要分别评估。上线前仍需在获得授权的数据上，按病例和机构分组验证局部误差、拒测率及风险分流的漏报和误报。

从仓库根目录运行专项测试。

```bash
(cd demo && python -B -m unittest -v test_clinical_photo_safety)
```
