# Candidate projects (43)

An index of the 43 open-source projects in the review workbook supplied with the design ("AI Models and Agents for Plastic Surgery on GitHub"). Reviewed through December 11, 2026. Project names open GitHub repositories. Commit IDs link to the reviewed versions. Dates are in UTC and include documentation changes.

> Review covered repositories, documentation and selected source files. Weight links are author-provided. No models were downloaded or clinically tested. Confirm unverified licenses before reuse.

The **Pathway** and **Design p.** columns follow the design's pathway pages (10–16) and the repository mapping (page 19). **Tool slot** names the PlastiCraft tool whose interface a candidate could sit behind once its code, weights, data and license pass review. Nothing listed here is integrated, downloaded or endorsed; the demo's tools are deterministic stand-ins.

16 of 43 entries carry an unverified license or an unverified part of one. Review code, weight, data and dependency licenses separately for every candidate (design p. 19).

## By pathway

- **R1 · Rhinoplasty**: LLM Rhinoplasty Planning (2), FaceStudio (14), 3D Facial Landmark Detection (15), Slicer 3DeepFL (16), Face Aesthetics Analysis (17), Envisage (18), UOT Rhinoplasty (20), RhinoplastyNet (21)
- **R2 · Longitudinal follow-up**: SurgWound / WoundQwen (3), WoundTrace (6), Wound Assessment Assistant (7), MEDIQA-WV 2025 (10), CW Doppler Free Flap (37), Free Flap Failure (38), Smartphone Free Flap (39), SAM-DR (43)
- **R3 · Digital twin**: OralGPT-CMF (4), DentVLM (5), OPDA (8), FAPOS (26), CAMOS (27), PINNOCHIO (28), NICE (29), DGCFP (30), GPOSC-Net (31), SkinFlaps (35), Bone Reconstruction Planner (36)
- **R4 · Dynamic facial function**: Dynaface (22), Emotrics (23), Periorbital Dataset (24), periorbitAI (25)
- **R5 · Breast reconstruction**: DiffuBreast (40), liRBSM (41), Breast Implant Size (42)
- **R6 · Knowledge and education**: Plastic Surgery Personal Tutor (1), SurgWound / WoundQwen (3), OralGPT-CMF (4), DentVLM (5), Wound Discovery Agent (9), MEDIQA-WV 2025 (10)
- **R7 · Aesthetic preview**: Zhimei Aesthetic Medicine Assistant (11), Beauty Agent (12), Envisage (18), LandmarkDiff (19)
- **Shared services**: MONAI Surgical Agent (13)
- **Additional baselines (cleft lip and palate)**: UCL Severity Analyzer (32), CLP Lip Abnormality Detection (33), INFACE / INCLEFT (34)

## Index

| # | Project | Clinical area | Type | Pathway | Tool slot | Access | License | Reviewed commit |
|---:|---|---|---|---|---|---|---|---|
| 1 | [Plastic Surgery Personal Tutor](https://github.com/raunakgoyalmbbs/plastic-surgery-personal-tutor) | Surgical education | Teaching agent | R6 | tutor.stage, evidence.search | Services required | MIT | [44eaee64](https://github.com/raunakgoyalmbbs/plastic-surgery-personal-tutor/commit/44eaee647ec4d3bec714a95d25f282d4b41bc083) (2026-07-07) |
| 2 | [LLM Rhinoplasty Planning](https://github.com/haogeh/llm-rhinoplasty-planning) | Rhinoplasty | Evaluation protocol | R1 | evaluation protocol | Protocol only | Unverified | [4ab49a77](https://github.com/haogeh/llm-rhinoplasty-planning/commit/4ab49a77210202b9458960600a72c46fcd94c17a) (2026-03-27) |
| 3 | [SurgWound / WoundQwen](https://github.com/xuxuxuxuxuxjh/SurgWound) | Surgical wound care | Vision-language model | R2, R6 | wound observations (review only) | LoRA adapters | MIT for code and adapters. CC BY-SA 4.0 for data. | [d0728377](https://github.com/xuxuxuxuxuxjh/SurgWound/commit/d0728377d362b45e9736892c149e60bc659cfc44) (2026-09-12) |
| 4 | [OralGPT-CMF](https://github.com/isjinghao/OralGPT/tree/main/OralGPT-CMF) | Craniofacial surgery | Vision-language model | R3, R6 | image review (review only) | Terms apply | Apache-2.0 for v1 weights. Intended for research. | [690d2c64](https://github.com/isjinghao/OralGPT/commit/690d2c640d5e40c9e3e99bb7ffd83809981bbc57) (2026-12-02) |
| 5 | [DentVLM](https://github.com/ZJUI-AI4H/DentVLM) | Craniofacial surgery | Vision-language model | R3, R6 | image review (review only) | Weights linked | Apache-2.0 for code. CC BY-NC 4.0 for weights. | [9463edb2](https://github.com/ZJUI-AI4H/DentVLM/commit/9463edb2af47f64510b0681efc20be6ecf870955) (2026-07-30) |
| 6 | [WoundTrace](https://github.com/woooj02/woundtrace) | Wound follow-up | Tool-using agent | R2 | photo.qc, wound.segment, wound.measure, wound.compare | Optional services | MIT for code. Weights limited to noncommercial research and demos. | [a5726a2e](https://github.com/woooj02/woundtrace/commit/a5726a2e67f073d6c3e17251807980485569ceb3) (2026-10-27) |
| 7 | [Wound Assessment Assistant](https://github.com/Karim-Zeyada/wound-assessment-assistant) | Wound follow-up | Tool-using agent | R2 | wound.segment | Weights needed | MIT with a notice limiting use to nonclinical settings. | [b5d4501c](https://github.com/Karim-Zeyada/wound-assessment-assistant/commit/b5d4501c57fb5d0147c3ae9799f4d3c1f9e7f7cc) (2026-11-20) |
| 8 | [OPDA](https://github.com/GaryGaoYao/OPDA) | Orbital reconstruction | Multi-agent prototype | R3 | twin.geometry (orbital) | Preview only | All rights reserved. | [8271c1fa](https://github.com/GaryGaoYao/OPDA/commit/8271c1faedab93fa405180d41a82b3c4044daf3c) (2026-07-20) |
| 9 | [Wound Discovery Agent](https://github.com/ReRezhang/wound-discovery-agent) | Wound research | Research agent | R6 | evidence.search (literature discovery) | Services required | Apache-2.0 | [78c16948](https://github.com/ReRezhang/wound-discovery-agent/commit/78c16948eed1c961202e7e8f51bda4cdd6bb4a51) (2026-08-03) |
| 10 | [MEDIQA-WV 2025](https://github.com/AHMRezaul/MEDIQA-WV-2025) | Wound follow-up | Multimodal retrieval and QA | R6, R2 | evidence.search (case retrieval) | Models needed | Code license unverified. Model terms vary. | [be5f43ad](https://github.com/AHMRezaul/MEDIQA-WV-2025/commit/be5f43ad7967c743478128fce6580a9486408de0) (2025-10-02) |
| 11 | [Zhimei Aesthetic Medicine Assistant](https://github.com/AzusaNeko/zhimei-medical-agent) | Aesthetic medicine in Chinese | Conversational agent | R7 | conversation intake (handoff only) | Optional services | Unverified | [e110df54](https://github.com/AzusaNeko/zhimei-medical-agent/commit/e110df544e8b12a761a5aa560f5fba59383bb877) (2026-09-20) |
| 12 | [Beauty Agent](https://github.com/jiangchaobo/beauty-agent) | Aesthetic medicine in Chinese | Conversational agent | R7 | conversation intake (handoff only) | Optional services | Unverified | [2f10eb31](https://github.com/jiangchaobo/beauty-agent/commit/2f10eb31cfe09341dbbe5dbca63c01f8aac34886) (2026-12-03) |
| 13 | [MONAI Surgical Agent](https://github.com/Project-MONAI/VLM-Surgical-Agent-Framework) | General surgery | Multi-agent framework | Shared | audit event log | Models needed | Repository license unverified. Separate model terms apply. | [5fac49a7](https://github.com/Project-MONAI/VLM-Surgical-Agent-Framework/commit/5fac49a71411fef3735026f02ec52d52b0f80f18) (2026-03-14) |
| 14 | [FaceStudio](https://github.com/sharing-123/facial-plastic-surgery-planner) | Facial plastic surgery | Measurement workbench | R1 | rhino.landmarks, rhino.measure | Code and examples | MIT for code. Assets and weights have separate terms. | [fe709620](https://github.com/sharing-123/facial-plastic-surgery-planner/commit/fe709620aa2ed34c42ae1d5d1a057eaa202fea3b) (2026-12-08) |
| 15 | [3D Facial Landmark Detection](https://github.com/research-digitized-rhinoplasty/3D-Facial-Landmark-Detection) | Rhinoplasty | Geometric measurement | R1 | rhino.landmarks (3D) | No training needed | GPL-3.0 | [a31c7307](https://github.com/research-digitized-rhinoplasty/3D-Facial-Landmark-Detection/commit/a31c73078616a492b6deed43b3620e04fe6e148d) (2024-04-29) |
| 16 | [Slicer 3DeepFL](https://github.com/cvherlasalle/Slicer3DeepFL) | Facial plastic surgery | 3D landmark detection | R1 | rhino.landmarks (3D) | Weights linked | MIT for the extension. Verify weight terms separately. | [9b6847db](https://github.com/cvherlasalle/Slicer3DeepFL/commit/9b6847db33d1f662d0e7dcf21b288436c77602ef) (2026-11-24) |
| 17 | [Face Aesthetics Analysis](https://github.com/varghaei/face-aesthetics-analysis) | Rhinoplasty | Postoperative measurement | R1 | rhino.measure (frontal ratios) | Own data needed | Unverified | [aa261d1e](https://github.com/varghaei/face-aesthetics-analysis/commit/aa261d1e5cdb775a81b5c512791ae05168ca395d) (2025-07-21) |
| 18 | [Envisage](https://github.com/dreamlessx/envisage) | Rhinoplasty | Appearance simulation | R1, R7 | preview.generate | Models needed | Repository license unverified. Separate FLUX terms apply. | [b3328a64](https://github.com/dreamlessx/envisage/commit/b3328a64ac02a31a09f9131052a1f9396521d1de) (2026-07-23) |
| 19 | [LandmarkDiff](https://github.com/dreamlessx/LandmarkDiff-public) | Facial plastic surgery | Appearance simulation | R7 | preview.generate | Models needed | MIT for code. Third-party model terms apply. | [e512b1ce](https://github.com/dreamlessx/LandmarkDiff-public/commit/e512b1ce6bd162d27d70edf77d0801e177a9617e) (2026-03-22) |
| 20 | [UOT Rhinoplasty](https://github.com/Anisha-R-Kumar/uot-rhinoplasty) | Rhinoplasty | Mathematical optimization | R1 | synthetic controls only | Code and examples | Unverified | [78a48fee](https://github.com/Anisha-R-Kumar/uot-rhinoplasty/commit/78a48fee2552b9313914c7d1a921ed4bc1ce5cb6) (2026-11-18) |
| 21 | [RhinoplastyNet](https://github.com/desimone/RhinoplastyNet) | Rhinoplasty | Image classification | R1 | none | Code and examples | Apache-2.0 | [2dfee84d](https://github.com/desimone/RhinoplastyNet/commit/2dfee84de743a64f0820082396c4c97c59dbf662) (2021-10-11) |
| 22 | [Dynaface](https://github.com/jeffheaton/dynaface) | Facial palsy and reconstruction | Motion analysis | R4 | motion.segment, motion.measure | Weights linked | Apache-2.0 for code. Model licenses vary. | [cd58a5a0](https://github.com/jeffheaton/dynaface/commit/cd58a5a0a020c2f7be2fe18555cf81a2088a1a7e) (2026-11-29) |
| 23 | [Emotrics](https://github.com/dguari1/Emotrics) | Facial palsy and reconstruction | Postoperative measurement | R4 | motion.measure (manual baseline) | App linked | MIT | [efba2887](https://github.com/dguari1/Emotrics/commit/efba28875f8f2340dfa8e1bc8ff65af8a88049e8) (2022-10-17) |
| 24 | [Periorbital Dataset](https://github.com/aiolab/periorbital-dataset) | Oculoplastic surgery | Segmentation and measurement | R4 | motion.measure (eyelid) | Weights linked | MIT for code. Check data and model terms separately. | [478cf636](https://github.com/aiolab/periorbital-dataset/commit/478cf63610a37d8d663c27ac46214892ef3dbbd9) (2026-01-21) |
| 25 | [periorbitAI](https://github.com/uw-biomedical-ml/periorbitAI) | Oculoplastic surgery | Segmentation and measurement | R4 | motion.measure (eyelid) | Weights linked | BSD-3-Clause | [422baab6](https://github.com/uw-biomedical-ml/periorbitAI/commit/422baab6848caf306b6f90410176bab278f6c904) (2021-06-08) |
| 26 | [FAPOS](https://github.com/RPIDIAL/FAPOS) | Orthognathic surgery | 3D prediction | R3 | twin.simulate | Weights needed | MIT for original code. CC BY-NC 4.0 for some modules. | [48e241ac](https://github.com/RPIDIAL/FAPOS/commit/48e241ac1dcdc4e6b07d069368ad593b4bd01532) (2026-11-10) |
| 27 | [CAMOS](https://github.com/RPIDIAL/CAMOS) | Orthognathic surgery | 3D prediction | R3 | twin.simulate (baseline) | Weights needed | MIT | [adcf9aed](https://github.com/RPIDIAL/CAMOS/commit/adcf9aeda9fde67fdc448febe161184dd77826bd) (2026-10-29) |
| 28 | [PINNOCHIO](https://github.com/RPIDIAL/PINNOCHIO) | Orthognathic surgery | Physics-informed prediction | R3 | twin.simulate (baseline) | Training required | Unverified | [cf57d3f8](https://github.com/RPIDIAL/PINNOCHIO/commit/cf57d3f87a4fae19cdc080e82ed5f7f61a5fa752) (2026-06-27) |
| 29 | [NICE](https://github.com/Bill-Yang-1/NICE) | Orthognathic surgery | 3D prediction | R3 | twin.simulate (baseline) | Training required | Unverified | [86a00769](https://github.com/Bill-Yang-1/NICE/commit/86a00769d99d46be633dde63beceee1133bdd4cc) (2025-11-10) |
| 30 | [DGCFP](https://github.com/MyHogsmeade/DGCFP) | Orthognathic surgery | 3D prediction | R3 | twin.simulate | Training required | Unverified | [5346bb75](https://github.com/MyHogsmeade/DGCFP/commit/5346bb75917cb4bee201879223a833fc38d07cd8) (2026-09-24) |
| 31 | [GPOSC-Net](https://github.com/Kim-Junsik/GPOSC-Net) | Orthognathic surgery | Image generation | R3 | twin.simulate (2D baseline) | Weights needed | MIT | [13d5454f](https://github.com/Kim-Junsik/GPOSC-Net/commit/13d5454f61653c6628e580c660d645c76963547e) (2025-02-12) |
| 32 | [UCL Severity Analyzer](https://github.com/Julian-JX/UCL-Severity-Analyzer) | Cleft lip and palate | Deformity grading | Baseline | none (grading baseline) | Weights linked | CC BY-NC 4.0 | [57be17af](https://github.com/Julian-JX/UCL-Severity-Analyzer/commit/57be17af8fca8abedc2bb424851c357e5056677a) (2025-11-24) |
| 33 | [CLP Lip Abnormality Detection](https://github.com/kgrosero/ICMI2024_Lip_Abnormality_Detection_for_CLP) | Cleft lip and palate | Postoperative measurement | Baseline | none (measurement baseline) | Weights linked | MIT for code. Verify model terms separately. | [777a4de3](https://github.com/kgrosero/ICMI2024_Lip_Abnormality_Detection_for_CLP/commit/777a4de3f094e175e72406d1741ff9332a1eaefb) (2025-05-22) |
| 34 | [INFACE / INCLEFT](https://github.com/tillns/INFACE) | Cleft lip and palate | 3D shape model | Baseline | twin.geometry (shape model) | By request | MIT for code. Models limited to academic research. | [93a22ce5](https://github.com/tillns/INFACE/commit/93a22ce5310991628999f5f9bb00203d4a1acaf7) (2026-09-23) |
| 35 | [SkinFlaps](https://github.com/uwgraphics/SkinFlaps) | Flap reconstruction | Physics simulation | R3 | twin.simulate | Code and examples | LICENSE lists three BSD clauses plus a disclaimer. README cites two. | [e5527463](https://github.com/uwgraphics/SkinFlaps/commit/e55274631041088a7ba6c2d3873762f20c3a51fa) (2026-09-19) |
| 36 | [Bone Reconstruction Planner](https://github.com/SlicerIGT/SlicerBoneReconstructionPlanner) | Flap reconstruction | Geometric planning | R3 | twin.geometry | No training needed | BSD-3-Clause | [0ddb4240](https://github.com/SlicerIGT/SlicerBoneReconstructionPlanner/commit/0ddb42405c7d2f2b512a06550220f7a8cbedc9a6) (2026-11-28) |
| 37 | [CW Doppler Free Flap](https://github.com/MR-AMJAD/cw-doppler-free-flap-classification) | Flap reconstruction | Signal classification | R2 | flap.monitor (audio) | Training required | Unverified | [4a121499](https://github.com/MR-AMJAD/cw-doppler-free-flap-classification/commit/4a1214992a5dc411b1fc0cf2243ed072c2b70fa3) (2026-09-06) |
| 38 | [Free Flap Failure](https://github.com/dodohu918/Free_flap_failure) | Flap reconstruction | Risk prediction | R2 | flap.monitor (risk) | Own data needed | Unverified | [2a51a0cb](https://github.com/dodohu918/Free_flap_failure/commit/2a51a0cba118dd147fb80c301077751abeabab79) (2025-06-10) |
| 39 | [Smartphone Free Flap](https://github.com/destie/Smartphone_Based_Free_Flap_Monitoring_Tool) | Flap reconstruction | Video analysis | R2 | flap.monitor (video) | Own data needed | Unverified | [058072ea](https://github.com/destie/Smartphone_Based_Free_Flap_Monitoring_Tool/commit/058072ea82fa7f20d5f7c763a46b0c84448df74f) (2022-07-01) |
| 40 | [DiffuBreast](https://github.com/wangyz0915/DiffuBreast) | Breast reconstruction | Image generation | R5 | breast.simulate | Weights linked | Repository license unverified. Separate component terms apply. | [1b70351f](https://github.com/wangyz0915/DiffuBreast/commit/1b70351ffea5d898c49a97e2e3c307e73bfe1f40) (2026-07-18) |
| 41 | [liRBSM](https://github.com/mweiherer/local-irbsm) | Breast reconstruction | 3D shape model | R5 | breast.surface | By request | MIT for code. Models limited to noncommercial use. | [e5e0ca6b](https://github.com/mweiherer/local-irbsm/commit/e5e0ca6b368cb72e0adcd787347a465df273689a) (2026-03-27) |
| 42 | [Breast Implant Size](https://github.com/drfibasile/PRS-Using-Machine-Learning-to-Predict-Breast-Implant-Size) | Breast surgery | Regression model | R5 | none | Own data needed | Unverified | [0799d99c](https://github.com/drfibasile/PRS-Using-Machine-Learning-to-Predict-Breast-Implant-Size/commit/0799d99c9465388df9ea25bb2c39723d0204bda3) (2023-06-02) |
| 43 | [SAM-DR](https://github.com/HLSS-Hen/Interactive-AI-assisted-pediatric-burn-assessment-based-on-smartphone-images) | Burn care | Segmentation and measurement | R2 | wound.segment (burns) | Weights linked | The README and model card specify Apache-2.0. | [0b312605](https://github.com/HLSS-Hen/Interactive-AI-assisted-pediatric-burn-assessment-based-on-smartphone-images/commit/0b3126055b788e0a2a7a7b34ef15f6fa2130b439) (2026-10-09) |

## Details

### 1. Plastic Surgery Personal Tutor

Surgical education · Teaching agent · access: Services required

- **Purpose, inputs and outputs.** Builds a knowledge graph from plastic surgery textbooks to answer questions, generate quizzes and tailor voice interactions to each resident’s training level.
- **Requirements and limitations.** Build a textbook index and configure Supabase and model APIs. Duke’s pilot assessed 50 interactions.
- **License.** MIT
- **Reviewed version.** [44eaee64](https://github.com/raunakgoyalmbbs/plastic-surgery-personal-tutor/commit/44eaee647ec4d3bec714a95d25f282d4b41bc083), 2026-07-07 (UTC)
- **Resources.** [Duke showcase](https://ai.duke.edu/duke-ai-in-education-summit/showcase/) · [Retrieval code](https://github.com/raunakgoyalmbbs/plastic-surgery-personal-tutor/blob/44eaee647ec4d3bec714a95d25f282d4b41bc083/supabase/functions/rag-query/index.ts)
- **PlastiCraft fit.** R6 (design p. 15, 19); tool slot: tutor.stage, evidence.search. Adapt textbook indexing and teaching interactions; rebuild the authorized index and keep answer keys apart from scoring rules.

### 2. LLM Rhinoplasty Planning

Rhinoplasty · Evaluation protocol · access: Protocol only

- **Purpose, inputs and outputs.** Compares surgical candidacy and technique selection using clinical notes alone or with frontal, profile and basal photographs.
- **Requirements and limitations.** Stanford reports 50 cases, three models and ten runs per case per model. Only fictional examples are included.
- **License.** Unverified
- **Reviewed version.** [4ab49a77](https://github.com/haogeh/llm-rhinoplasty-planning/commit/4ab49a77210202b9458960600a72c46fcd94c17a), 2026-03-27 (UTC)
- **Resources.** [Study prompts](https://github.com/haogeh/llm-rhinoplasty-planning/blob/4ab49a77210202b9458960600a72c46fcd94c17a/README.md)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: evaluation protocol. Adapt the blinded comparison: history alone, history plus images, then both plus reviewed measurements. Published examples are fictional.

### 3. SurgWound / WoundQwen

Surgical wound care · Vision-language model · access: LoRA adapters

- **Purpose, inputs and outputs.** Analyzes incision features, assesses infection risk and clinical urgency, then generates a wound report.
- **Requirements and limitations.** Three surgeons annotated 686 images. The eight LoRA adapters require the HuatuoGPT-Vision-7B-Qwen2.5VL base model.
- **License.** MIT for code and adapters. CC BY-SA 4.0 for data.
- **Reviewed version.** [d0728377](https://github.com/xuxuxuxuxuxjh/SurgWound/commit/d0728377d362b45e9736892c149e60bc659cfc44), 2026-09-12 (UTC)
- **Resources.** [8 adapters](https://huggingface.co/xuxuxuxuxu/WoundQwen/tree/main) · [Paper](https://doi.org/10.1038/s41746-026-02791-3)
- **PlastiCraft fit.** R2, R6 (design p. 11, 19); tool slot: wound observations (review only). Pair the adapters with the matching base model. Surgical wound data alone cannot validate burn or flap tasks.

### 4. OralGPT-CMF

Craniofacial surgery · Vision-language model · access: Terms apply

- **Purpose, inputs and outputs.** Answers sequential questions about maxillofacial cases using images and notes. Scores visual perception, diagnosis and treatment separately.
- **Requirements and limitations.** The v1 release contains merged Qwen3-VL-4B weights. The current training example uses LoRA with Qwen3.5-9B.
- **License.** Apache-2.0 for v1 weights. Intended for research.
- **Reviewed version.** [690d2c64](https://github.com/isjinghao/OralGPT/commit/690d2c640d5e40c9e3e99bb7ffd83809981bbc57), 2026-12-02 (UTC)
- **Resources.** [4B weights](https://huggingface.co/OralGPT/OralGPT-CMF-v1/tree/main) · [Training script](https://github.com/isjinghao/OralGPT/blob/690d2c640d5e40c9e3e99bb7ffd83809981bbc57/OralGPT-CMF/sft/train.sh)
- **PlastiCraft fit.** R3, R6 (design p. 18, 19); tool slot: image review (review only). Evaluate image understanding, diagnostic and treatment questions separately. v1 merged weights and the current training example use different base models.

### 5. DentVLM

Craniofacial surgery · Vision-language model · access: Weights linked

- **Purpose, inputs and outputs.** Identifies facial patterns, malocclusion and abnormalities in dental images. Answers image-based questions and localizes findings.
- **Requirements and limitations.** The study covers seven imaging modalities. The model supports orthognathic research but does not generate plastic surgery plans.
- **License.** Apache-2.0 for code. CC BY-NC 4.0 for weights.
- **Reviewed version.** [9463edb2](https://github.com/ZJUI-AI4H/DentVLM/commit/9463edb2af47f64510b0681efc20be6ecf870955), 2026-07-30 (UTC)
- **Resources.** [Model card](https://huggingface.co/ZJU-AI4H/DentVLM) · [Paper](https://doi.org/10.1038/s41467-026-75718-x)
- **PlastiCraft fit.** R3, R6 (design p. 18); tool slot: image review (review only). Benchmark on craniofacial image questions alongside OralGPT-CMF; flag unvalidated views for review.

### 6. WoundTrace

Wound follow-up · Tool-using agent · access: Optional services

- **Purpose, inputs and outputs.** Checks photo quality and scale, measures wound area, tracks changes and requests human review.
- **Requirements and limitations.** Local mode uses rules. The agent uses Amazon Bedrock. The authors report a mean Dice score of 0.39 on an external lower-limb wound dataset.
- **License.** MIT for code. Weights limited to noncommercial research and demos.
- **Reviewed version.** [a5726a2e](https://github.com/woooj02/woundtrace/commit/a5726a2e67f073d6c3e17251807980485569ceb3), 2026-10-27 (UTC)
- **Resources.** [Model card](https://github.com/woooj02/woundtrace/blob/a5726a2e67f073d6c3e17251807980485569ceb3/app/models/README.md) · [Agent code](https://github.com/woooj02/woundtrace/blob/a5726a2e67f073d6c3e17251807980485569ceb3/app/agent.py)
- **PlastiCraft fit.** R2 (design p. 11, 19); tool slot: photo.qc, wound.segment, wound.measure, wound.compare. Distinguish local rules from cloud services. External lower-limb Dice of 0.39 prevents direct ranking against other sites.

### 7. Wound Assessment Assistant

Wound follow-up · Tool-using agent · access: Weights needed

- **Purpose, inputs and outputs.** Selects vision tools by photo quality, scale and wound type for surgical incisions, burns and diabetic foot wounds.
- **Requirements and limitations.** This teaching prototype can simulate outputs if ONNX files are missing. The burn detector’s model card reports an mAP50 of 0.1087.
- **License.** MIT with a notice limiting use to nonclinical settings.
- **Reviewed version.** [b5d4501c](https://github.com/Karim-Zeyada/wound-assessment-assistant/commit/b5d4501c57fb5d0147c3ae9799f4d3c1f9e7f7cc), 2026-11-20 (UTC)
- **Resources.** [Orchestrator](https://github.com/Karim-Zeyada/wound-assessment-assistant/blob/b5d4501c57fb5d0147c3ae9799f4d3c1f9e7f7cc/app/backend/agent/orchestrator.py) · [Burn model card](https://github.com/Karim-Zeyada/wound-assessment-assistant/blob/b5d4501c57fb5d0147c3ae9799f4d3c1f9e7f7cc/models/burn_degree/v1/model_card.md)
- **PlastiCraft fit.** R2 (design p. 19); tool slot: wound.segment. Disable simulated outputs before any comparison.

### 8. OPDA

Orbital reconstruction · Multi-agent prototype · access: Preview only

- **Purpose, inputs and outputs.** Supports clinician oversight of image segmentation, orbital shape prediction, patient-specific implant design and review.
- **Requirements and limitations.** The authors list the paper as under review. The installer and license are pending. The project illustrates how to assign agent roles.
- **License.** All rights reserved.
- **Reviewed version.** [8271c1fa](https://github.com/GaryGaoYao/OPDA/commit/8271c1faedab93fa405180d41a82b3c4044daf3c), 2026-07-20 (UTC)
- **Resources.** [Release notes](https://github.com/GaryGaoYao/OPDA/blob/8271c1faedab93fa405180d41a82b3c4044daf3c/README.md)
- **PlastiCraft fit.** R3 (design p. 12, 19); tool slot: twin.geometry (orbital). Reuse only the role workflow until the installer and license are verified.

### 9. Wound Discovery Agent

Wound research · Research agent · access: Services required

- **Purpose, inputs and outputs.** Identifies wound dressing research questions in PubMed and PMC, checks for prior work and generates testable hypotheses.
- **Requirements and limitations.** Includes a notebook and search logs. Requires an Alibaba Cloud Model Studio API key. Check novelty against the original papers.
- **License.** Apache-2.0
- **Reviewed version.** [78c16948](https://github.com/ReRezhang/wound-discovery-agent/commit/78c16948eed1c961202e7e8f51bda4cdd6bb4a51), 2026-08-03 (UTC)
- **Resources.** [Notebook](https://github.com/ReRezhang/wound-discovery-agent/blob/78c16948eed1c961202e7e8f51bda4cdd6bb4a51/notebook/wound_agent.ipynb)
- **PlastiCraft fit.** R6 (design p. 15); tool slot: evidence.search (literature discovery). Adapt literature discovery; merge preprints with published versions.

### 10. MEDIQA-WV 2025

Wound follow-up · Multimodal retrieval and QA · access: Models needed

- **Purpose, inputs and outputs.** Uses CLIP and MiniLM to retrieve two similar cases, then passes them to Llama 4 to answer wound care questions.
- **Requirements and limitations.** Requires the original shared-task data and a language model. Useful as a baseline for case retrieval.
- **License.** Code license unverified. Model terms vary.
- **Reviewed version.** [be5f43ad](https://github.com/AHMRezaul/MEDIQA-WV-2025/commit/be5f43ad7967c743478128fce6580a9486408de0), 2025-10-02 (UTC)
- **Resources.** [Implementation](https://github.com/AHMRezaul/MEDIQA-WV-2025/blob/be5f43ad7967c743478128fce6580a9486408de0/README.md) · [Shared task](https://sites.google.com/view/mediqa-2025/mediqa-wv)
- **PlastiCraft fit.** R6, R2 (design p. 15); tool slot: evidence.search (case retrieval). Adapt case retrieval; analogous cases are never indications.

### 11. Zhimei Aesthetic Medicine Assistant

Aesthetic medicine in Chinese · Conversational agent · access: Optional services

- **Purpose, inputs and outputs.** Uses LangGraph to coordinate patient education, appointment booking, risk review and handoff to staff.
- **Requirements and limitations.** A simulated workflow is available. Live use requires databases and an LLM. The system forwards images to staff without interpreting them.
- **License.** Unverified
- **Reviewed version.** [e110df54](https://github.com/AzusaNeko/zhimei-medical-agent/commit/e110df544e8b12a761a5aa560f5fba59383bb877), 2026-09-20 (UTC)
- **Resources.** [Workflow code](https://github.com/AzusaNeko/zhimei-medical-agent/blob/e110df544e8b12a761a5aa560f5fba59383bb877/Code/app/graph/build.py) · [Technical guide](https://github.com/AzusaNeko/zhimei-medical-agent/blob/e110df544e8b12a761a5aa560f5fba59383bb877/Code/README.md)
- **PlastiCraft fit.** R7 (design p. 19); tool slot: conversation intake (handoff only). Use only as an intake and handoff example.

### 12. Beauty Agent

Aesthetic medicine in Chinese · Conversational agent · access: Optional services

- **Purpose, inputs and outputs.** Routes eight types of requests, retrieves information from ChromaDB and transfers cases to staff as needed.
- **Requirements and limitations.** Without an API key, the app uses local rules and ten sample entries. Mock tests cannot establish live model performance.
- **License.** Unverified
- **Reviewed version.** [2f10eb31](https://github.com/jiangchaobo/beauty-agent/commit/2f10eb31cfe09341dbbe5dbca63c01f8aac34886), 2026-12-03 (UTC)
- **Resources.** [Agent code](https://github.com/jiangchaobo/beauty-agent/blob/2f10eb31cfe09341dbbe5dbca63c01f8aac34886/app/agent.py) · [Entry point](https://github.com/jiangchaobo/beauty-agent/blob/2f10eb31cfe09341dbbe5dbca63c01f8aac34886/main.py)
- **PlastiCraft fit.** R7 (design p. 19); tool slot: conversation intake (handoff only). Use only as an intake and handoff example.

### 13. MONAI Surgical Agent

General surgery · Multi-agent framework · access: Models needed

- **Purpose, inputs and outputs.** Assigns agents to answer intraoperative questions, log events, annotate video and draft postoperative notes.
- **Requirements and limitations.** The default model targets cholecystectomy videos. Plastic surgery applications require procedure-specific labels and validation.
- **License.** Repository license unverified. Separate model terms apply.
- **Reviewed version.** [5fac49a7](https://github.com/Project-MONAI/VLM-Surgical-Agent-Framework/commit/5fac49a71411fef3735026f02ec52d52b0f80f18), 2026-03-14 (UTC)
- **Resources.** [Default model](https://huggingface.co/nvidia/Qwen2.5-VL-7B-Surg-CholecT50) · [User guide](https://github.com/Project-MONAI/VLM-Surgical-Agent-Framework/blob/5fac49a71411fef3735026f02ec52d52b0f80f18/README.md)
- **PlastiCraft fit.** Shared (design p. 19); tool slot: audit event log. Adapt the event logs and revalidate default tasks.

### 14. FaceStudio

Facial plastic surgery · Measurement workbench · access: Code and examples

- **Purpose, inputs and outputs.** Uses 478 facial landmarks in the browser to assess nasal profiles, facial palsy videos and cleft lip anatomy, and to mark scars.
- **Requirements and limitations.** Optional MobileSAM weights require a separate download. The earlier U-Net is unavailable. Planning suggestions rely on clinically unvalidated rules.
- **License.** MIT for code. Assets and weights have separate terms.
- **Reviewed version.** [fe709620](https://github.com/sharing-123/facial-plastic-surgery-planner/commit/fe709620aa2ed34c42ae1d5d1a057eaa202fea3b), 2026-12-08 (UTC)
- **Resources.** [Backend code](https://github.com/sharing-123/facial-plastic-surgery-planner/blob/fe709620aa2ed34c42ae1d5d1a057eaa202fea3b/server/app/main.py) · [Registration](https://doi.org/10.17605/OSF.IO/ESW47)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: rhino.landmarks, rhino.measure. Compare with 3D nasal landmarks, Slicer 3DeepFL and frontal ratios on the same views.

### 15. 3D Facial Landmark Detection

Rhinoplasty · Geometric measurement · access: No training needed

- **Purpose, inputs and outputs.** Locates the nasal alae, tip, columella and other landmarks on 3D facial scans using geometric features.
- **Requirements and limitations.** Standardize scan axes and orientation first. Useful as an interpretable baseline for 3D measurements.
- **License.** GPL-3.0
- **Reviewed version.** [a31c7307](https://github.com/research-digitized-rhinoplasty/3D-Facial-Landmark-Detection/commit/a31c73078616a492b6deed43b3620e04fe6e148d), 2024-04-29 (UTC)
- **Resources.** [Paper](https://doi.org/10.1109/ACCESS.2023.3255099)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: rhino.landmarks (3D). Compare on matched views; report landmark error against two annotators.

### 16. Slicer 3DeepFL

Facial plastic surgery · 3D landmark detection · access: Weights linked

- **Purpose, inputs and outputs.** Uses a multiview convolutional network to locate landmarks across batches of 3D facial meshes.
- **Requirements and limitations.** Download the weights in 3D Slicer and align meshes to the BioFace3D reference space. Check landmark definitions before analysis.
- **License.** MIT for the extension. Verify weight terms separately.
- **Reviewed version.** [9b6847db](https://github.com/cvherlasalle/Slicer3DeepFL/commit/9b6847db33d1f662d0e7dcf21b288436c77602ef), 2026-11-24 (UTC)
- **Resources.** [Base models](https://bitbucket.org/cv_her_lasalle/bioface3d) · [Methods paper](https://doi.org/10.1016/j.cmpb.2025.109010)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: rhino.landmarks (3D). Verify weight terms separately from the extension license.

### 17. Face Aesthetics Analysis

Rhinoplasty · Postoperative measurement · access: Own data needed

- **Purpose, inputs and outputs.** Calculates five measures covering alar width ratios, relative nasal length, tip deviation and nostril symmetry.
- **Requirements and limitations.** The authors report 366 photo pairs. Supply standardized frontal images and assess patient satisfaction separately.
- **License.** Unverified
- **Reviewed version.** [aa261d1e](https://github.com/varghaei/face-aesthetics-analysis/commit/aa261d1e5cdb775a81b5c512791ae05168ca395d), 2025-07-21 (UTC)
- **Resources.** [Nasal metrics](https://github.com/varghaei/face-aesthetics-analysis/blob/aa261d1e5cdb775a81b5c512791ae05168ca395d/src/nose_morphometry/main.py) · [Symmetry code](https://github.com/varghaei/face-aesthetics-analysis/blob/aa261d1e5cdb775a81b5c512791ae05168ca395d/src/face_symmetry/main.py)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: rhino.measure (frontal ratios). Frontal ratios only; needs local data.

### 18. Envisage

Rhinoplasty · Appearance simulation · access: Models needed

- **Purpose, inputs and outputs.** Generates a target appearance from a frontal preoperative photo. Offers eight presets each for rhinoplasty, blepharoplasty and facelift.
- **Requirements and limitations.** The manifest lists 1,109 cases without source images. The demo and scoring scripts use different FLUX versions. The authors recommend at least 24 GB of VRAM.
- **License.** Repository license unverified. Separate FLUX terms apply.
- **Reviewed version.** [b3328a64](https://github.com/dreamlessx/envisage/commit/b3328a64ac02a31a09f9131052a1f9396521d1de), 2026-07-23 (UTC)
- **Resources.** [Scoring code](https://github.com/dreamlessx/envisage/blob/b3328a64ac02a31a09f9131052a1f9396521d1de/scripts/burn_preset_ablation.py) · [Case manifest](https://github.com/dreamlessx/envisage/blob/b3328a64ac02a31a09f9131052a1f9396521d1de/data/expanded_test_split/manifest.json)
- **PlastiCraft fit.** R1, R7 (design p. 16, 19); tool slot: preview.generate. Read-only access to approved R1 inputs; prohibit measured outputs. The manifest omits source photos.

### 19. LandmarkDiff

Facial plastic surgery · Appearance simulation · access: Models needed

- **Purpose, inputs and outputs.** Combines 478 landmarks, radial basis function warping and ControlNet to produce 2D previews with adjustable intensity.
- **Requirements and limitations.** Obtain third-party base models separately. The model catalog lists specialty checkpoints as in training or planned.
- **License.** MIT for code. Third-party model terms apply.
- **Reviewed version.** [e512b1ce](https://github.com/dreamlessx/LandmarkDiff-public/commit/e512b1ce6bd162d27d70edf77d0801e177a9617e), 2026-03-22 (UTC)
- **Resources.** [Model status](https://github.com/dreamlessx/LandmarkDiff-public/blob/e512b1ce6bd162d27d70edf77d0801e177a9617e/MODEL_ZOO.md) · [Inference code](https://github.com/dreamlessx/LandmarkDiff-public/blob/e512b1ce6bd162d27d70edf77d0801e177a9617e/landmarkdiff/inference.py)
- **PlastiCraft fit.** R7 (design p. 16); tool slot: preview.generate. Confirm specialty weights before testing landmark controls.

### 20. UOT Rhinoplasty

Rhinoplasty · Mathematical optimization · access: Code and examples

- **Purpose, inputs and outputs.** Uses unbalanced optimal transport to model nasal cartilage supply, demand and surgical plan complexity.
- **Requirements and limitations.** Six clinicians rated two synthetic scenarios. Simpler methods ranked the plans identically. The revision scenario showed a supply–demand mismatch.
- **License.** Unverified
- **Reviewed version.** [78a48fee](https://github.com/Anisha-R-Kumar/uot-rhinoplasty/commit/78a48fee2552b9313914c7d1a921ed4bc1ce5cb6), 2026-11-18 (UTC)
- **Resources.** [Paper](https://ai.jmir.org/2026/1/e107274) · [Analysis code](https://github.com/Anisha-R-Kumar/uot-rhinoplasty/blob/78a48fee2552b9313914c7d1a921ed4bc1ce5cb6/reanalysis.py)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: synthetic controls only. Reserve for synthetic controls.

### 21. RhinoplastyNet

Rhinoplasty · Image classification · access: Code and examples

- **Purpose, inputs and outputs.** Uses a convolutional network to classify preoperative and postoperative photographs. Includes training, conversion and iOS examples.
- **Requirements and limitations.** The model classified 85% of 2,269 test images correctly. This task does not predict an individual’s postoperative appearance.
- **License.** Apache-2.0
- **Reviewed version.** [2dfee84d](https://github.com/desimone/RhinoplastyNet/commit/2dfee84de743a64f0820082396c4c97c59dbf662), 2021-10-11 (UTC)
- **Resources.** [Paper](https://pubmed.ncbi.nlm.nih.gov/31633665/)
- **PlastiCraft fit.** R1 (design p. 10); tool slot: none. Classifies surgical status; cannot validate individual outcomes.

### 22. Dynaface

Facial palsy and reconstruction · Motion analysis · access: Weights linked

- **Purpose, inputs and outputs.** Detects 98 facial landmarks in photographs and videos to quantify bilateral symmetry and changes in movement.
- **Requirements and limitations.** Includes a link to three ONNX models and supports CSV and Excel export. Standardize pose, lighting and movement instructions across visits.
- **License.** Apache-2.0 for code. Model licenses vary.
- **Reviewed version.** [cd58a5a0](https://github.com/jeffheaton/dynaface/commit/cd58a5a0a020c2f7be2fe18555cf81a2088a1a7e), 2026-11-29 (UTC)
- **Resources.** [Model bundle](https://data.heatonresearch.com/dynaface/model/2/dynaface_models.zip) · [FAQ](https://github.com/jeffheaton/dynaface/blob/cd58a5a0a020c2f7be2fe18555cf81a2088a1a7e/FAQ.md)
- **PlastiCraft fit.** R4 (design p. 13); tool slot: motion.segment, motion.measure. Automated baseline; compare with manually adjustable Emotrics.

### 23. Emotrics

Facial palsy and reconstruction · Postoperative measurement · access: App linked

- **Purpose, inputs and outputs.** Locates 68 manually adjustable landmarks on still images and compares facial function at two visits for the same patient.
- **Requirements and limitations.** Useful for follow-up after facial palsy, eyelid loading and smile reanimation. Check compatibility with older dependencies.
- **License.** MIT
- **Reviewed version.** [efba2887](https://github.com/dguari1/Emotrics/commit/efba28875f8f2340dfa8e1bc8ff65af8a88049e8), 2022-10-17 (UTC)
- **Resources.** [Setup guide](https://github.com/dguari1/Emotrics/blob/efba28875f8f2340dfa8e1bc8ff65af8a88049e8/README.md)
- **PlastiCraft fit.** R4 (design p. 13); tool slot: motion.measure (manual baseline). Manually adjustable baseline for comparison.

### 24. Periorbital Dataset

Oculoplastic surgery · Segmentation and measurement · access: Weights linked

- **Purpose, inputs and outputs.** Uses DeepLabV3 to segment periorbital structures and measure distances for quantitative oculoplastic research.
- **Requirements and limitations.** Links to models, data and a Python package. The original task uses general periorbital photographs. Validate performance on postoperative images separately.
- **License.** MIT for code. Check data and model terms separately.
- **Reviewed version.** [478cf636](https://github.com/aiolab/periorbital-dataset/commit/478cf63610a37d8d663c27ac46214892ef3dbbd9), 2026-01-21 (UTC)
- **Resources.** [Model files](https://huggingface.co/grnahass/periorbital_segmentation/tree/main) · [Dataset](https://zenodo.org/records/13916845)
- **PlastiCraft fit.** R4 (design p. 13); tool slot: motion.measure (eyelid). Evaluate eyelid measures; check data and model terms separately.

### 25. periorbitAI

Oculoplastic surgery · Segmentation and measurement · access: Weights linked

- **Purpose, inputs and outputs.** Extracts eyelid and periorbital measurements from color photographs for retrospective batch analysis.
- **Requirements and limitations.** Download PSPNet_best separately from GitHub Releases and place it in the code directory as instructed.
- **License.** BSD-3-Clause
- **Reviewed version.** [422baab6](https://github.com/uw-biomedical-ml/periorbitAI/commit/422baab6848caf306b6f90410176bab278f6c904), 2021-06-08 (UTC)
- **Resources.** [Releases](https://github.com/uw-biomedical-ml/periorbitAI/releases) · [Paper](https://doi.org/10.1016/j.ajo.2021.05.007)
- **PlastiCraft fit.** R4 (design p. 13); tool slot: motion.measure (eyelid). Evaluate eyelid measures.

### 26. FAPOS

Orthognathic surgery · 3D prediction · access: Weights needed

- **Purpose, inputs and outputs.** Extracts 282 landmarks from a preoperative facial STL file and uses a diffusion transformer to generate the postoperative soft-tissue surface.
- **Requirements and limitations.** Medical Image Analysis, 2026. Paired data from 60 patients are private. The model omits planned bone movements, limiting comparisons of specific plans.
- **License.** MIT for original code. CC BY-NC 4.0 for some modules.
- **Reviewed version.** [48e241ac](https://github.com/RPIDIAL/FAPOS/commit/48e241ac1dcdc4e6b07d069368ad593b4bd01532), 2026-11-10 (UTC)
- **Resources.** [Paper](https://doi.org/10.1016/j.media.2026.103934) · [Inference code](https://github.com/RPIDIAL/FAPOS/blob/48e241ac1dcdc4e6b07d069368ad593b4bd01532/run_fapos.py)
- **PlastiCraft fit.** R3 (design p. 12); tool slot: twin.simulate. Compare with DGCFP on matched tasks; they need different inputs for bone movement.

### 27. CAMOS

Orthognathic surgery · 3D prediction · access: Weights needed

- **Purpose, inputs and outputs.** Predicts 3D landmarks with a multiscale autoregressive model, then reconstructs the facial surface using thin-plate splines.
- **Requirements and limitations.** MICCAI 2025. The authors report fine-tuning on 86 patients. Data are private. Inference requires paths to two sets of weights.
- **License.** MIT
- **Reviewed version.** [adcf9aed](https://github.com/RPIDIAL/CAMOS/commit/adcf9aeda9fde67fdc448febe161184dd77826bd), 2026-10-29 (UTC)
- **Resources.** [Conference paper](https://papers.miccai.org/miccai-2025/0320-Paper1908.html) · [Inference code](https://github.com/RPIDIAL/CAMOS/blob/adcf9aeda9fde67fdc448febe161184dd77826bd/run_camos.py)
- **PlastiCraft fit.** R3 (design p. 19); tool slot: twin.simulate (baseline). Compare 2D cephalometry and 3D surface tasks separately.

### 28. PINNOCHIO

Orthognathic surgery · Physics-informed prediction · access: Training required

- **Purpose, inputs and outputs.** Predicts soft-tissue deformation from planned bone movements. Trains on finite element simulations and fine-tunes on postoperative facial scans.
- **Requirements and limitations.** The authors report fivefold cross-validation in 40 patients. They do not release patient data or trained weights.
- **License.** Unverified
- **Reviewed version.** [cf57d3f8](https://github.com/RPIDIAL/PINNOCHIO/commit/cf57d3f87a4fae19cdc080e82ed5f7f61a5fa752), 2026-06-27 (UTC)
- **Resources.** [Data format](https://github.com/RPIDIAL/PINNOCHIO/blob/cf57d3f87a4fae19cdc080e82ed5f7f61a5fa752/code/data_structure.md) · [Inference code](https://github.com/RPIDIAL/PINNOCHIO/blob/cf57d3f87a4fae19cdc080e82ed5f7f61a5fa752/code/inference.py)
- **PlastiCraft fit.** R3 (design p. 19); tool slot: twin.simulate (baseline). Compare 2D cephalometry and 3D surface tasks separately.

### 29. NICE

Orthognathic surgery · 3D prediction · access: Training required

- **Purpose, inputs and outputs.** Represents the maxilla, mandible and facial soft tissues as neural implicit fields and learns how surgery changes their shape.
- **Requirements and limitations.** The repository cites AAAI 2026 and mentions a few demo cases. Training requires paired CT-derived surface meshes and corresponding points.
- **License.** Unverified
- **Reviewed version.** [86a00769](https://github.com/Bill-Yang-1/NICE/commit/86a00769d99d46be633dde63beceee1133bdd4cc), 2025-11-10 (UTC)
- **Resources.** [Prediction code](https://github.com/Bill-Yang-1/NICE/blob/86a00769d99d46be633dde63beceee1133bdd4cc/scripts/fit/predict_face.py) · [Data format](https://github.com/Bill-Yang-1/NICE/blob/86a00769d99d46be633dde63beceee1133bdd4cc/README.md)
- **PlastiCraft fit.** R3 (design p. 19); tool slot: twin.simulate (baseline). Compare 2D cephalometry and 3D surface tasks separately.

### 30. DGCFP

Orthognathic surgery · 3D prediction · access: Training required

- **Purpose, inputs and outputs.** Uses dual graph convolutions to predict facial soft-tissue changes under different skeletal movement plans.
- **Requirements and limitations.** Clinical data are private. Supply preoperative and postoperative 3D meshes, a bone movement plan and landmarks.
- **License.** Unverified
- **Reviewed version.** [5346bb75](https://github.com/MyHogsmeade/DGCFP/commit/5346bb75917cb4bee201879223a833fc38d07cd8), 2026-09-24 (UTC)
- **Resources.** [Paper](https://pubmed.ncbi.nlm.nih.gov/39332232/) · [Training code](https://github.com/MyHogsmeade/DGCFP/blob/5346bb75917cb4bee201879223a833fc38d07cd8/main.py)
- **PlastiCraft fit.** R3 (design p. 12); tool slot: twin.simulate. Compare with FAPOS on matched tasks.

### 31. GPOSC-Net

Orthognathic surgery · Image generation · access: Weights needed

- **Purpose, inputs and outputs.** Predicts cephalometric landmarks and uses soft-tissue contours and latent diffusion to generate a postoperative lateral cephalogram.
- **Requirements and limitations.** The configuration specifies two stages of weights. The output is a 2D cephalogram and cannot replace 3D soft-tissue prediction.
- **License.** MIT
- **Reviewed version.** [13d5454f](https://github.com/Kim-Junsik/GPOSC-Net/commit/13d5454f61653c6628e580c660d645c76963547e), 2025-02-12 (UTC)
- **Resources.** [Paper](https://pubmed.ncbi.nlm.nih.gov/40091067/) · [Configuration](https://github.com/Kim-Junsik/GPOSC-Net/blob/13d5454f61653c6628e580c660d645c76963547e/configs/inference.yaml)
- **PlastiCraft fit.** R3 (design p. 19); tool slot: twin.simulate (2D baseline). Compare 2D cephalometry and 3D surface tasks separately.

### 32. UCL Severity Analyzer

Cleft lip and palate · Deformity grading · access: Weights linked

- **Purpose, inputs and outputs.** Uses HRNet to detect landmarks in frontal and columellar views, then grades nasal deformity using symmetry and angles.
- **Requirements and limitations.** The release page lists model files and a Windows app. Source images are private. The grading criteria draw partly on unpublished work.
- **License.** CC BY-NC 4.0
- **Reviewed version.** [57be17af](https://github.com/Julian-JX/UCL-Severity-Analyzer/commit/57be17af8fca8abedc2bb424851c357e5056677a), 2025-11-24 (UTC)
- **Resources.** [Releases](https://github.com/Julian-JX/UCL-Severity-Analyzer/releases) · [License](https://github.com/Julian-JX/UCL-Severity-Analyzer/blob/57be17af8fca8abedc2bb424851c357e5056677a/LICENSE)
- **PlastiCraft fit.** Baseline (design p. 19); tool slot: none (grading baseline). Assess by age, growth stage and intended use.

### 33. CLP Lip Abnormality Detection

Cleft lip and palate · Postoperative measurement · access: Weights linked

- **Purpose, inputs and outputs.** A transformer normalizes lip shape. A Siamese network then detects residual lip abnormalities after repair.
- **Requirements and limitations.** ICMI 2024. Includes a training notebook and a link to weights. The inference script named in the README was missing from the repository root.
- **License.** MIT for code. Verify model terms separately.
- **Reviewed version.** [777a4de3](https://github.com/kgrosero/ICMI2024_Lip_Abnormality_Detection_for_CLP/commit/777a4de3f094e175e72406d1741ff9332a1eaefb), 2025-05-22 (UTC)
- **Resources.** [Model files](https://utdallas.box.com/s/x91oipx80hg6kxjx051bvr0qu0sciw8n) · [Replication guide](https://github.com/kgrosero/ICMI2024_Lip_Abnormality_Detection_for_CLP/blob/777a4de3f094e175e72406d1741ff9332a1eaefb/README.md)
- **PlastiCraft fit.** Baseline (design p. 19); tool slot: none (measurement baseline). Assess by age, growth stage and intended use.

### 34. INFACE / INCLEFT

Cleft lip and palate · 3D shape model · access: By request

- **Purpose, inputs and outputs.** Models infant faces, heads, palates and cleft lips to study developmental variation and anatomical differences.
- **Requirements and limitations.** Only academic researchers can request model parameters from the team. Account for age and anatomical site when comparing cases.
- **License.** MIT for code. Models limited to academic research.
- **Reviewed version.** [93a22ce5](https://github.com/tillns/INFACE/commit/93a22ce5310991628999f5f9bb00203d4a1acaf7), 2026-09-23 (UTC)
- **Resources.** [Author page](https://cgl.ethz.ch/publications/papers/paperSch26a.php) · [Access details](https://github.com/tillns/INFACE/blob/93a22ce5310991628999f5f9bb00203d4a1acaf7/README.md)
- **PlastiCraft fit.** Baseline (design p. 19); tool slot: twin.geometry (shape model). Assess by age, growth stage and intended use.

### 35. SkinFlaps

Flap reconstruction · Physics simulation · access: Code and examples

- **Purpose, inputs and outputs.** Simulates facial flaps and cleft lip repair with multiresolution tetrahedral meshes and projective dynamics. Supports replay of surgical actions.
- **Requirements and limitations.** The C++ simulator includes recorded cases. Check platform and physics library compatibility. The README and LICENSE differ on the number of clauses.
- **License.** LICENSE lists three BSD clauses plus a disclaimer. README cites two.
- **Reviewed version.** [e5527463](https://github.com/uwgraphics/SkinFlaps/commit/e55274631041088a7ba6c2d3873762f20c3a51fa), 2026-09-19 (UTC)
- **Resources.** [License](https://github.com/uwgraphics/SkinFlaps/blob/e55274631041088a7ba6c2d3873762f20c3a51fa/LICENSE) · [Paper](https://doi.org/10.1097/GOX.0000000000006820)
- **PlastiCraft fit.** R3 (design p. 12); tool slot: twin.simulate. Replay training cases for local flaps.

### 36. Bone Reconstruction Planner

Flap reconstruction · Geometric planning · access: No training needed

- **Purpose, inputs and outputs.** Plans mandibular reconstruction with a vascularized fibula flap in 3D Slicer and generates patient-specific surgical guides.
- **Requirements and limitations.** Requires segmented images and geometric inputs. The operator determines the surgical plan.
- **License.** BSD-3-Clause
- **Reviewed version.** [0ddb4240](https://github.com/SlicerIGT/SlicerBoneReconstructionPlanner/commit/0ddb42405c7d2f2b512a06550220f7a8cbedc9a6), 2026-11-28 (UTC)
- **Resources.** [Paper](https://doi.org/10.1016/j.stlm.2023.100109) · [User guide](https://github.com/SlicerIGT/SlicerBoneReconstructionPlanner/blob/0ddb42405c7d2f2b512a06550220f7a8cbedc9a6/README.md)
- **PlastiCraft fit.** R3 (design p. 12); tool slot: twin.geometry. Test interactive geometry for craniofacial reconstruction.

### 37. CW Doppler Free Flap

Flap reconstruction · Signal classification · access: Training required

- **Purpose, inputs and outputs.** Classifies eight-second continuous-wave Doppler recordings as noise, pedicle artery signals or perforator vessel signals.
- **Requirements and limitations.** Includes training code for Wav2Vec2 and random forests. Raw audio is unavailable in the repository. The task does not predict flap necrosis.
- **License.** Unverified
- **Reviewed version.** [4a121499](https://github.com/MR-AMJAD/cw-doppler-free-flap-classification/commit/4a1214992a5dc411b1fc0cf2243ed072c2b70fa3), 2026-09-06 (UTC)
- **Resources.** [Training code](https://github.com/MR-AMJAD/cw-doppler-free-flap-classification/blob/4a1214992a5dc411b1fc0cf2243ed072c2b70fa3/train_wav2vec2.py)
- **PlastiCraft fit.** R2 (design p. 11); tool slot: flap.monitor (audio). Sound classification cannot establish perfusion; AI cannot clear alerts.

### 38. Free Flap Failure

Flap reconstruction · Risk prediction · access: Own data needed

- **Purpose, inputs and outputs.** Compares logistic regression, random forests and other flap failure models using demographic, laboratory and surgical variables.
- **Requirements and limitations.** Supply structured case records. Exclude variables available only during surgery when predicting risk preoperatively.
- **License.** Unverified
- **Reviewed version.** [2a51a0cb](https://github.com/dodohu918/Free_flap_failure/commit/2a51a0cba118dd147fb80c301077751abeabab79), 2025-06-10 (UTC)
- **Resources.** [Notebook](https://github.com/dodohu918/Free_flap_failure/blob/2a51a0cba118dd147fb80c301077751abeabab79/20231020_try_with_HTN_and_smoking.ipynb)
- **PlastiCraft fit.** R2 (design p. 11); tool slot: flap.monitor (risk). Exclude intraoperative and postoperative information from preoperative predictions.

### 39. Smartphone Free Flap

Flap reconstruction · Video analysis · access: Own data needed

- **Purpose, inputs and outputs.** Extracts skin color and pulse changes from smartphone videos to compare signals during arterial and venous occlusion.
- **Requirements and limitations.** An early prototype with preprocessing and statistical methods. Validate simulated occlusion and actual postoperative vascular compromise separately.
- **License.** Unverified
- **Reviewed version.** [058072ea](https://github.com/destie/Smartphone_Based_Free_Flap_Monitoring_Tool/commit/058072ea82fa7f20d5f7c763a46b0c84448df74f), 2022-07-01 (UTC)
- **Resources.** [Project notes](https://github.com/destie/Smartphone_Based_Free_Flap_Monitoring_Tool/blob/058072ea82fa7f20d5f7c763a46b0c84448df74f/README.md)
- **PlastiCraft fit.** R2 (design p. 11); tool slot: flap.monitor (video). Review smartphone monitoring separately from bedside findings.

### 40. DiffuBreast

Breast reconstruction · Image generation · access: Weights linked

- **Purpose, inputs and outputs.** Simulates postoperative chest CT from a preoperative CT scan, a region of interest and the intended implant geometry.
- **Requirements and limitations.** MICCAI 2026. Requires BiomedCLIP and MedVAE. Inference code is available. Pipeline commands and some postprocessing steps are missing.
- **License.** Repository license unverified. Separate component terms apply.
- **Reviewed version.** [1b70351f](https://github.com/wangyz0915/DiffuBreast/commit/1b70351ffea5d898c49a97e2e3c307e73bfe1f40), 2026-07-18 (UTC)
- **Resources.** [Conference paper](https://papers.miccai.org/miccai-2026/0806-Paper4830.html) · [Inference code](https://github.com/wangyz0915/DiffuBreast/blob/1b70351ffea5d898c49a97e2e3c307e73bfe1f40/inference.py)
- **PlastiCraft fit.** R5 (design p. 14); tool slot: breast.simulate. Uses preoperative CT, regional masks and implant geometry; resolve dependencies first.

### 41. liRBSM

Breast reconstruction · 3D shape model · access: By request

- **Purpose, inputs and outputs.** Reconstructs the breast surface from standard RGB video using structure from motion and a neural parametric shape model.
- **Requirements and limitations.** MELBA 2026. Register your institution and email on the project site. Accurate patient-specific scale requires a reference distance.
- **License.** MIT for code. Models limited to noncommercial use.
- **Reviewed version.** [e5e0ca6b](https://github.com/mweiherer/local-irbsm/commit/e5e0ca6b368cb72e0adcd787347a465df273689a), 2026-03-27 (UTC)
- **Resources.** [Access request](https://rbsm.re-mic.de/local-implicit/) · [Model license](https://rbsm.re-mic.de/)
- **PlastiCraft fit.** R5 (design p. 14); tool slot: breast.surface. Model access needs an application; noncommercial use.

### 42. Breast Implant Size

Breast surgery · Regression model · access: Own data needed

- **Purpose, inputs and outputs.** Uses a decision tree and structured features such as body measurements to estimate historically selected implant sizes.
- **Requirements and limitations.** The authors describe 1,000 cases. Training data are unavailable. Past choices do not establish the best implant size for an individual.
- **License.** Unverified
- **Reviewed version.** [0799d99c](https://github.com/drfibasile/PRS-Using-Machine-Learning-to-Predict-Breast-Implant-Size/commit/0799d99c9465388df9ea25bb2c39723d0204bda3), 2023-06-02 (UTC)
- **Resources.** [Model code](https://github.com/drfibasile/PRS-Using-Machine-Learning-to-Predict-Breast-Implant-Size/blob/0799d99c9465388df9ea25bb2c39723d0204bda3/CODE)
- **PlastiCraft fit.** R5 (design p. 14); tool slot: none. Historical sizing describes past preferences; it cannot identify an optimal size.

### 43. SAM-DR

Burn care · Segmentation and measurement · access: Weights linked

- **Purpose, inputs and outputs.** Generates a burn-depth heatmap from a smartphone photo, supports interactive threshold adjustment and exports annotations.
- **Requirements and limitations.** The study used 294 images from 94 children. The reported Dice score of 0.96 measures wound segmentation. The repository includes only part of the code.
- **License.** The README and model card specify Apache-2.0.
- **Reviewed version.** [0b312605](https://github.com/HLSS-Hen/Interactive-AI-assisted-pediatric-burn-assessment-based-on-smartphone-images/commit/0b3126055b788e0a2a7a7b34ef15f6fa2130b439), 2026-10-09 (UTC)
- **Resources.** [Model files](https://huggingface.co/HLSS/SAM-DR/tree/main) · [Paper](https://doi.org/10.1038/s41598-026-48169-z)
- **PlastiCraft fit.** R2 (design p. 11); tool slot: wound.segment (burns). Evaluated on pediatric burns; validate by age and device.
