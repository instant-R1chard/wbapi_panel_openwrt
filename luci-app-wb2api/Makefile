include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wb2api
PKG_VERSION:=1.0.0
PKG_RELEASE:=2

LUCI_TITLE:=WorkBuddy2API Gateway Control Panel
LUCI_DEPENDS:=+wb2api +curl +rpcd-mod-ucode +ucode
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
