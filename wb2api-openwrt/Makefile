include $(TOPDIR)/rules.mk

PKG_NAME:=wb2api
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

include $(INCLUDE_DIR)/package.mk

# Pure files package: the prebuilt binary is shipped under files/, no source to compile.
define Build/Prepare
endef

define Build/Configure
endef

define Build/Compile
endef


define Package/wb2api
  SECTION:=net
  CATEGORY:=Network
  TITLE:=WorkBuddy2API OpenAI-compatible gateway
  DEPENDS:=+ca-certificates
endef

define Package/wb2api/description
 WorkBuddy2API gateway with embedded web panel.
 The binary is cross-compiled in GitHub Actions and supplied in files/usr/bin/.
endef

# The gateway binary is cross-compiled in .github/workflows/build.yml and placed
# into files/usr/bin/wb2api by scripts/build-ipk.sh before packaging.
define Package/wb2api/install
	$(INSTALL_DIR) $(1)/usr/bin $(1)/etc/wb2api/data $(1)/etc/wb2api/auths $(1)/usr/share/wb2api $(1)/etc/config $(1)/etc/init.d
	$(INSTALL_BIN) ./files/usr/bin/wb2api $(1)/usr/bin/wb2api
	$(INSTALL_BIN) ./files/usr/bin/wb2api-bridge $(1)/usr/bin/wb2api-bridge
	$(CP) ./files/usr/share/wb2api/config.example.json $(1)/usr/share/wb2api/config.example.json
	$(INSTALL_DATA) ./files/etc/config/wb2api $(1)/etc/config/wb2api
	$(INSTALL_BIN) ./files/etc/init.d/wb2api $(1)/etc/init.d/wb2api
	$(INSTALL_BIN) ./files/etc/init.d/wb2api-bridge $(1)/etc/init.d/wb2api-bridge
	$(INSTALL_CONF) ./files/etc/config/wb2api-bridge $(1)/etc/config/wb2api-bridge
endef

$(eval $(call BuildPackage,wb2api))
