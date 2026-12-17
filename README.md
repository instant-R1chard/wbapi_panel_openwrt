# wb2api_panel_openwrt

WorkBuddy2API 的 OpenWrt 25.12 LuCI 插件。

- 目标架构：x86_64 / aarch64_cortex-a53
- 构建：GitHub Actions 用官方 OpenWrt SDK 容器产出 apk（未签名）
- 网关二进制：取自上游 release，校验 sha256 + ELF 架构
