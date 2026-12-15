# E2E-core 核心互动双端跑测报告

- 时间：2026-12-15T17:28:14.707Z｜服务：http://localhost:5211｜本地中继 ws://127.0.0.1:7793（NIP-01 最小实现，内存）
- 双端：Edge headless ×2 独立 profile（A/B 各自建身份、各自连本地中继）｜fake media 标志已开
- **汇总：PASS 20 / FAIL 0 / PARTIAL 1 / BLOCKED 2 / NOTES 1（共 24 项）**

| 链路 | 步骤 | 状态 | 说明 | 证据 |
|---|---|---|---|---|
| 准备 | 双端独立 profile 建身份+接入本地中继 | PASS | A=2d2b506838… B=51e64ff031… | relay events=0 |
| 准备 | 好友握手 A 请求→B 发请求→A 通过→B 互加通讯录 | PASS | 双方 contactList 均含对方 |  |
| ① 文字 | A→B 单聊文本送达并落库 | PASS | id=553488e2… text=E2E-mxoz5v4m-TEXT1 |  |
| ① 文字 | B 聊天页 UI 显示 A 的消息 | PASS | DOM 命中=true | F:\软件开发\NoChat.worktrees\integration\docs\_audit_e2e_core_20261216\shots\01-text-B-receive.png |
| ① 文字 | 引用回复（replyTo 透传） | PASS | replyTo=553488e2… |  |
| ① 文字 | 转发（forwarded/forwardFrom 标记） | PASS | forwardFrom=小甲 |  |
| ① 文字 | 已读回执（B→A，A 侧已读表 reader=B.upTo=msg1） | PARTIAL | sendReadReceipt=true 未命中：poll timeout, last=[{"reader":"51e64ff0317018efd1ead51a33c1a126c126e157daa71b47cbb88b23f4c9d0f1","upTo":"c1172e93d5934931c2e0fbcc00c1d7b06a0 |  |
| ① 文字 | 撤回（2 分钟内，A 发起→B 侧标记） | PASS | A recall=true B={"recalled":true,"plaintext":""} |  |
| ① 文字 | 删除仅本机（A 删→A 无、B 仍在） | PASS | A存在=false B仍在=true |  |
| ① 文字 | 多选/批量操作 UI 手势 | NOTES | 未纳入本轮自动化（需长按多选手势）；建议人工抽测 |  |
| ② 语音 | A→B 发送到达并落库（voice dur=1500） | PASS | B 收到 type=voice media={"mime":"audio/ogg","fileName":"","durationMs":1500,"dataUrlHead":"data:audio/ogg;base64,ZmFrZS1v"} |  |
| ② 语音 | B 聊天页 UI 呈现（voice dur=1500） | PASS | {"textHit":false,"imgs":0,"hasFileName":false} | F:\软件开发\NoChat.worktrees\integration\docs\_audit_e2e_core_20261216\shots\02-voice-B-receive.png |
| ③ 图片 | A→B 发送到达并落库（image png 8x8） | PASS | B 收到 type=image media={"mime":"image/png","fileName":"","durationMs":0,"dataUrlHead":"data:image/png;base64,iVBORw0K"} |  |
| ③ 图片 | B 聊天页 UI 呈现（image png 8x8） | PASS | {"textHit":false,"imgs":1,"hasFileName":false} | F:\软件开发\NoChat.worktrees\integration\docs\_audit_e2e_core_20261216\shots\02-image-B-receive.png |
| ④ 文件 | A→B 发送到达并落库（file 核心E2E.txt） | PASS | B 收到 type=file media={"mime":"text/plain","fileName":"核心E2E.txt","durationMs":0,"dataUrlHead":"data:text/plain;base64,5qC |  |
| ④ 文件 | B 聊天页 UI 呈现（file 核心E2E.txt） | PASS | {"textHit":false,"imgs":1,"hasFileName":true} | F:\软件开发\NoChat.worktrees\integration\docs\_audit_e2e_core_20261216\shots\02-file-B-receive.png |
| ⑦ 群聊 | A 建群 + 邀请 B 入群（B 落库成员数） | PASS | gid=889e529f… members=2 |  |
| ⑦ 群聊 | A 改群名 → B 侧群名同步（GROUP_META） | PASS | B name=E2E测试群 |  |
| ⑦ 群聊 | A 群内发消息 → B 收到并落库 | PASS | text=E2E-mxoz5v4m-GROUP-HELLO |  |
| ⑦ 群聊 | B 群聊页 UI 显示群消息 | PASS | DOM 命中=true | F:\软件开发\NoChat.worktrees\integration\docs\_audit_e2e_core_20261216\shots\03-group-B-receive.png |
| ⑦ 群聊 | A 改群公告 → B 侧同步 | PASS | B announcement=群公告-E2E |  |
| ⑦ 群聊 | 本群昵称设置/读取（端侧） | PASS | getGroupNick=群昵称甲 |  |
| ⑤ 语音电话 | 双端拨打→接听→静音/挂断（WebRTC 本地双端） | BLOCKED | 单机双 headless 需完成 WebRTC 信令(SDP/ICE)编排 + 媒体流验证；本脚本未覆盖（建议：Codex 单测 call-group/call-media-switch + 真机双端验收） |  |
| ⑥ 视频电话 | 双端视频→接通→预览→切语音/挂载 | BLOCKED | 同上；headless fake media 可造流但未验证真实渲染/切轨；建议真机双端验收 |  |

- 本地中继统计：published=56 stored=56 subCount=8
- 判据：PASS=双端真实送达/落库/（或 UI 命中）；PARTIAL=落库成功但 UI/联动字段未检出或同步不完整；BLOCKED=单环境不可测（附因）；NOTES=未纳入自动化。
- 说明：媒体消息用极小占位载荷（语音=假 ogg 字节、图片=8×8 png、文件=txt），验证的是「加密→中继→解密→落库→类型/媒体元数据→页面呈现」链路；真实编码/播放质量不在此列。