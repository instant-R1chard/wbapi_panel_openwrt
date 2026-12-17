include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-wb2api
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

LUCI_TITLE:=WorkBuddy2API Gateway Control Panel
LUCI_DEPENDS:=+wb2api
LUCI_PKGARCH:=all

include $(TOPDIR)/feeds/luci/luci.mk

$(eval $(call BuildPackage,$(PKG_NAME)))

# Local files-only LuCI package: no upstream source archive. gh-action-sdk
# calls package/<name>/download and /check explicitly; define them as no-ops.
package/luci-app-wb2api/download:
	@true

package/luci-app-wb2api/check:
	@true
