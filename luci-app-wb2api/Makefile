include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wb2api
PKG_VERSION:=1.0.0
PKG_RELEASE:=2

LUCI_TITLE:=WorkBuddy2API Gateway Control Panel
LUCI_DEPENDS:=+wb2api +curl +rpcd-mod-ucode +ucode
LUCI_PKGARCH:=all

# Pure files LuCI package: no source to compile.
define Build/Prepare
endef

define Build/Configure
endef

define Build/Compile
endef


include $(TOPDIR)/feeds/luci/luci.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
