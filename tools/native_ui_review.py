"""Navigation, focus and geometry checks on the actual native settings window."""
def select_preference(h, field, value):
    select_appearance_page(h, 'themes' if field == 'theme-mode' else 'interface')
    row = f'.appearance-control:has([data-appearance-field="{field}"])'
    h['click'](f'{row} .custom-select-trigger')
    h['click'](f'{row} [data-value="{value}"]')

def select_theme(h, theme_id):
    select_appearance_page(h, 'themes')
    card = f'[data-theme-id="{theme_id}"]'
    if not h['shown'](card):
        mode = h['read']("return document.querySelector(arguments[0]).closest('[data-theme-options]').dataset.themeOptions;", card)
        h['click'](f'[data-theme-picker-mode="{mode}"]')
    h['click'](card)


def select_appearance_page(h, page):
    tab = f'[data-appearance-page="{page}"]'
    if not h['shown'](f'{tab}[aria-selected="true"]'):
        h['click'](tab)


def assert_settings_width(h, page):
    geometry = h['read']("""
        const dialog = document.querySelector('.settings-dialog');
        const content = dialog.querySelector('.settings-content');
        const labels = [...dialog.querySelectorAll('.settings-nav-item > span:last-child')];
        return {width: innerWidth, dialog: dialog.scrollWidth - dialog.clientWidth,
            content: content.scrollWidth - content.clientWidth,
            clipped: labels.filter(label => label.scrollWidth > label.clientWidth + 1).map(label => label.textContent)};
    """)
    assert geometry['dialog'] <= 1 and geometry['content'] <= 1 and not geometry['clipped'], (page, geometry)
    h['check_layout']('.settings-dialog', f'settings-{page.replace("/", "-")}')


def activate_by_keyboard(h, selector):
    # WebDriver pointer coordinates are unreliable while the native webview is zoomed.
    assert h['execute']("""
        const control = [...document.querySelectorAll(arguments[0])].find(el => el.getClientRects().length);
        control?.focus();
        return control === document.activeElement;
    """, selector, idempotent=True), selector
    h['request']('POST', f"/session/{h['session']}/actions", {'actions': [
        {'type': 'key', 'id': 'native-layout-keyboard', 'actions': [
            {'type': phase, 'value': '\ue007'} for phase in ('keyDown', 'keyUp')
        ]},
    ]})
    h['activations']['keyboard'] += 1


def review_enlarged_settings(h, pages):
    def set_sizes(text_size, scale):
        revision = h['invoke']('load_config')['revision']
        h['invoke']('save_config_settings', profile=None, expectedRevision=revision, updates=[
            {'key': 'interface-text-size', 'values': [text_size]},
            {'key': 'interface-scale', 'values': [scale] if scale else []},
        ])

    rect = f"/session/{h['session']}/window/rect"
    h['request']('POST', rect, {'width': 640, 'height': 480})
    try:
        for width, scale in [(640, None), (320, '2')]:
            set_sizes('130', scale)
            h['wait'](lambda: h['read']("""
                return Math.abs(innerWidth - arguments[0]) <= 2 &&
                    Math.abs(parseFloat(getComputedStyle(document.documentElement).fontSize) - 20.8) < .1;
            """, width), 'enlarged Settings matches the expected viewport and text size')
            for page in pages:
                activate_by_keyboard(h, f'[data-settings-page="{page}"]')
                h['wait'](lambda: h['shown'](f'[data-settings-page-panel="{page}"]'), f'{page} selected by keyboard')
                assert_settings_width(h, page)
                if page == 'appearance':
                    for subpage in ('themes', 'interface'):
                        activate_by_keyboard(h, f'[data-appearance-page="{subpage}"]')
                        h['wait'](lambda: h['shown'](f'[data-appearance-page="{subpage}"][aria-selected="true"]'), f'{subpage} selected by keyboard')
                        assert_settings_width(h, f'appearance/{subpage}')
    finally:
        set_sizes('100', None)
        h['request']('POST', rect, {'width': 1200, 'height': 780})
        h['wait'](lambda: h['read']("""
            return Math.abs(innerWidth - 1200) <= 2 && getComputedStyle(document.documentElement).fontSize === '16px';
        """), 'desktop Settings viewport and default text size restored')
    h['check']('all Settings pages keep readable navigation and fit without horizontal scrolling at 130% text and 100% or 200% zoom')


def review_custom_theme(h, config_file):
    h['click']('[data-theme-picker-mode="dark"]')
    original_config = config_file.read_text()
    original_theme = h['read']("return document.querySelector('#app').dataset.colorTheme;")
    try:
        assert h['read']("""
            return ['light','dark'].map(mode => document.querySelectorAll(`[data-theme-options=${mode}] .theme-card`).length);
        """) == [14, 16]
        h['click']('[data-action="edit-custom-theme"]')
        h['execute']("""
            const input = document.querySelector('[data-theme-color="background"]');
            input.value = '#10242c';
            input.dispatchEvent(new Event('input', {bubbles:true}));
        """)
        assert h['read']("""
            return document.querySelector('[data-theme-preview]').style.getPropertyValue('--term-bg')==='#10242c'
                && document.querySelector('#app').dataset.colorTheme===arguments[0];
        """, original_theme)
        h['screenshot']('settings-custom-theme.png')
        h['click']('[data-action="cancel-custom-theme"]')
        assert config_file.read_text() == original_config
        h['click']('[data-action="edit-custom-theme"]')
        h['click']('.custom-theme-base .custom-select-trigger')
        h['click']('.custom-theme-base [data-value="catppuccin-mocha"]')
        h['execute']("""
            const input = document.querySelector('[data-theme-color="background"]');
            input.value = '#10242c';
            input.dispatchEvent(new Event('input', {bubbles:true}));
        """)
        h['click']('form[data-form="custom-theme"] button[type="submit"]')
        h['wait'](lambda: h['shown']('[data-theme-id="custom-dark"]'), 'saved custom theme is available in the gallery')
        assert 'app-custom-theme-dark = {"base":"catppuccin-mocha","colors":{"background":"#10242c"}}' in config_file.read_text()
        select_theme(h, 'custom-dark')
        h['wait'](lambda: 'app-theme = custom-dark' in config_file.read_text() and h['read']("""
            return document.querySelector('#app').dataset.colorTheme==='custom-dark'
                && getComputedStyle(document.documentElement).getPropertyValue('--terminal-background').trim()==='#10242c';
        """), 'custom theme applies to the workspace and running terminal')
        h['check']('expanded theme galleries and custom palette preview, cancel, configuration save and live terminal application')
    finally:
        config_file.write_text(original_config)
        h['wait'](lambda: h['read']("return document.querySelector('#app').dataset.colorTheme===arguments[0];", original_theme), 'original workspace theme restored')


def run(h):
    # Called while Settings is open. Every page must fit narrow and desktop layouts,
    # remain reachable by keyboard, and keep its footer available at a larger UI scale.
    h['click']('[data-settings-page="appearance"]')
    select_appearance_page(h, 'interface')
    terminal_font = h['read']("return getComputedStyle(document.querySelector('.terminal-host:not([hidden])')).fontFamily;")
    assert h['read']("return getComputedStyle(document.documentElement).fontFamily.includes('system-ui');")
    h['click']('.interface-font-control .custom-select-trigger')
    h['click']('.interface-font-control [data-value="georgia"]')
    assert h['read']("""
        const font = getComputedStyle(document.documentElement).fontFamily;
        const interfaceElements = ['.workspace-tab-copy', '.term-tab-title', '.sidebar-search input',
            '.appearance-section > h4', '.settings-nav-item', '.interface-font-control .custom-select-trigger'];
        return font.includes('Georgia') && interfaceElements.every(selector => getComputedStyle(document.querySelector(selector)).fontFamily === font)
            && getComputedStyle(document.querySelector('.terminal-host:not([hidden])')).fontFamily === arguments[0];
    """, terminal_font), 'font choice should update the app immediately and preserve shell typography'
    config_file = h['config'] / 'config'
    h['wait'](lambda: 'interface-font = georgia' in config_file.read_text(), 'interface font saved in the main config')
    h['click']('[data-settings-page="terminal"]')
    assert h['read']("return getComputedStyle(document.querySelector('.config-setting-label')).fontFamily.includes('Georgia');")
    h['click']('[data-settings-page="appearance"]')
    assert h['read']("return document.querySelector('[data-field=interface-font]').value==='georgia';")
    h['click']('[data-action="browse-interface-fonts"]')
    search = '[data-installed-font-search]'
    h['wait'](lambda: h['shown']('.installed-font-option'), 'installed fonts load from the native catalog')
    h['type_into'](search, 'missing-font-for-ci-4821')
    assert h['read']("return document.querySelector('[data-installed-font-status]').textContent==='No matching fonts.';")
    h['type_into'](search, 'dejavu sans')
    h['wait'](lambda: h['shown']('.installed-font-option[data-interface-font="installed:DejaVu Sans"]'), 'installed family matches case-insensitive search')
    h['request']('POST', f"/session/{h['session']}/actions", {'actions': [{'type': 'key', 'id': 'installed-font', 'actions': [
        {'type': 'keyDown', 'value': '\ue015'}, {'type': 'keyUp', 'value': '\ue015'},
        {'type': 'keyDown', 'value': '\ue007'}, {'type': 'keyUp', 'value': '\ue007'},
    ]}]})
    h['wait'](lambda: 'interface-font = installed:DejaVu Sans' in config_file.read_text(), 'installed font saved by keyboard selection')
    assert h['read']("return document.querySelector('[data-field=interface-font]').value==='installed:DejaVu Sans' && getComputedStyle(document.documentElement).fontFamily.includes('DejaVu Sans') && getComputedStyle(document.querySelector('.terminal-host:not([hidden])')).fontFamily===arguments[0];", terminal_font)
    h['check']('installed interface fonts are searchable and selectable by keyboard, with the selected family persisted')
    h['click']('.interface-font-control .custom-select-trigger')
    h['click']('.interface-font-control [data-value="system"]')
    h['wait'](lambda: 'interface-font = system' in config_file.read_text(), 'system UI font restored in the main config')
    h['check']('Appearance updates and saves the app-wide font while the terminal keeps its own font')
    size_metrics = """const size = selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize);
        return {chrome:size('.settings-nav-item'), terminal:size('.terminal-host:not([hidden])'), width:innerWidth};"""
    before = h['read'](size_metrics)
    select_preference(h, 'interface-text-size', '130')
    h['wait'](lambda: 'interface-text-size = 130' in config_file.read_text()
              and h['read'](size_metrics)['chrome'] > before['chrome'], 'interface text size saved and applied')
    after = h['read'](size_metrics)
    assert abs(after['chrome'] / before['chrome'] - 1.3) < 0.01 and after['terminal'] == before['terminal'] and after['width'] == before['width'], (before, after)
    select_preference(h, 'interface-text-size', '100')
    h['wait'](lambda: h['read'](size_metrics) == before, 'default text size restored')
    padding = "return parseFloat(getComputedStyle(document.querySelector('.settings-row')).paddingTop);"
    standard = h['read'](padding)
    select_preference(h, 'interface-density', 'compact')
    h['wait'](lambda: h['read'](padding) < standard, 'Compact density reduces settings spacing')
    select_preference(h, 'interface-density', 'comfortable')
    h['wait'](lambda: h['read'](padding) > standard, 'Comfortable density increases settings spacing')
    select_preference(h, 'interface-density', 'default')
    h['wait'](lambda: h['read'](padding) == standard, 'default density restored')
    motion = "return getComputedStyle(document.querySelector('.appearance-control .custom-select-trigger')).transitionDuration;"
    select_preference(h, 'interface-motion', 'reduce')
    h['wait'](lambda: h['read'](motion) == '0s', 'reduced motion disables transitions')
    select_preference(h, 'interface-motion', 'full')
    h['wait'](lambda: h['read'](motion) != '0s', 'full motion enables transitions')
    select_preference(h, 'interface-motion', 'system')
    h['wait'](lambda: h['read']("return document.documentElement.dataset.interfaceMotion==='system';"), 'system motion restored')
    h['check']('text size, density and motion update independently of terminal font size and webview zoom')

    select_preference(h, 'theme-mode', 'system')
    h['wait'](lambda: 'app-theme = system' in config_file.read_text() and h['read']("""
        const dark = matchMedia('(prefers-color-scheme: dark)').matches;
        return document.querySelectorAll('.theme-card[aria-pressed=true]').length===2
          && document.querySelector('#app').dataset.colorTheme===(dark ? 'ternway-dark' : 'ternway-light');
    """), 'system mode selects separate theme presets and applies the current mode')
    h['click']('[data-theme-picker-mode="dark"]')
    h['execute']("document.querySelector('[data-theme-picker-mode=dark]').focus();")
    h['wait'](lambda: h['read']("return document.activeElement?.dataset.themePickerMode==='dark';"),
              'dark theme tab receives focus before sending an arrow key')
    original_theme = h['read']("return document.querySelector('#app').dataset.colorTheme;")
    h['request']('POST', f"/session/{h['session']}/actions", {'actions': [{'type': 'key', 'id': 'theme-tabs', 'actions': [
        {'type': 'keyDown', 'value': '\ue014'}, {'type': 'keyUp', 'value': '\ue014'},
    ]}]})
    h['wait'](lambda: h['read']("""
      return document.activeElement.dataset.themePickerMode==='light'
        && !!document.querySelector('[data-theme-options="dark"][hidden]')
        && document.querySelector('#app').dataset.colorTheme===arguments[0];
    """, original_theme), 'keyboard switches the visible theme group without applying a preset')
    # Observe the synchronous focus response before compositor pointer events
    # or the config watcher can update the preview a second time.
    assert h['execute']("""
      const card = document.querySelector('[data-theme-id=github-light-high-contrast]');
      card.focus({preventScroll: true});
      return document.activeElement===card
        && document.querySelector('[data-theme-preview]').dataset.themePreview===card.dataset.themeId
        && document.querySelector('#app').dataset.colorTheme===arguments[0];
    """, original_theme), 'preset focus updates only the workspace preview'
    h['check']('theme groups support keyboard navigation and preview a preset before applying it')
    select_theme(h, 'github-light-high-contrast')
    select_theme(h, 'dracula')
    h['wait'](lambda: all(line in config_file.read_text() for line in ('app-theme = system', 'app-theme-light = github-light-high-contrast', 'app-theme-dark = dracula')), 'both preferred presets saved')
    h['wait'](lambda: h['read']("""
        const selected = [...document.querySelectorAll('.theme-card[aria-pressed=true]')].map(card => card.dataset.themeId);
        return selected.includes('github-light-high-contrast') && selected.includes('dracula') &&
          document.querySelector('#app').dataset.colorTheme === (matchMedia('(prefers-color-scheme: dark)').matches ? 'dracula' : 'github-light-high-contrast');
    """), 'active workspace matches current system side')
    select_preference(h, 'theme-mode', 'manual')
    h['wait'](lambda: h['read']("return document.querySelectorAll('.theme-card[aria-pressed=true]').length===1;"), 'manual theme restored')
    select_theme(h, 'ternway-dark')
    h['wait'](lambda: 'app-theme = ternway-dark' in config_file.read_text(), 'default manual palette restored')
    h['check']('system theme keeps separate light and dark presets and selects the current system palette')
    h['screenshot']('settings-appearance-preferences.png')
    review_custom_theme(h, config_file)
    pages = ('appearance', 'terminal', 'connections', 'security', 'updates', 'about')
    for width,height in [(640,480),(1200,780)]:
        h['request']('POST',f"/session/{h['session']}/window/rect",{'width':width,'height':height})
        for page in pages:
            h['click'](f'[data-settings-page="{page}"]')
            result=h['read']("""const modal=document.querySelector('.modal-settings'),footer=document.querySelector('.settings-footer'),nav=document.querySelector('.settings-nav');
const r=modal.getBoundingClientRect(), f=footer.getBoundingClientRect(),n=nav.getBoundingClientRect();
return {sections:document.querySelectorAll('.settings-group').length,overflow:modal.scrollHeight-modal.clientHeight,left:r.left,right:r.right,footer:f.bottom,nav:n.top,width:innerWidth,height:innerHeight};""")
            assert result['sections']==1, (page,result)
            assert result['left']>=-1 and result['right']<=result['width']+1 and result['footer']<=result['height']+1 and result['nav']>=0, (page,result)
            assert result['overflow']<=1,(page,result)
            h['request']('POST',f"/session/{h['session']}/actions",{'actions':[{'type':'key','id':'ui-review','actions':[{'type':'keyDown','value':'\ue004'},{'type':'keyUp','value':'\ue004'}]}]})
            assert h['read']("return !!document.activeElement?.closest('.modal-settings');"), page
        h['screenshot'](f'settings-review-all-pages-{width}.png')
    h['click']('[data-settings-page="appearance"]')
    select_appearance_page(h, 'interface')
    h['execute']("document.querySelector('.app-toast')?.remove();document.querySelector('[data-action=interface-scale-increase]').click();document.querySelector('[data-action=interface-scale-reset]').click();return true;")
    h['wait'](lambda:h['read']("return document.querySelector('.app-toast')?.textContent.includes('Interface scale set to 100%') && Math.abs(innerWidth-1200)<2;"),'rapid zoom then reset applies final choice')
    h['click']('[data-action="dismiss-toast"]')
    h['check']('rapid interface scale changes finish in request order and reset remains available while zoom is pending')
    h['click']('[data-action="interface-scale-increase"]')
    h['wait'](lambda:h['read']("return Math.abs(innerWidth-1000)<2;"),'native webview applies 120% zoom')
    h['wait'](lambda:h['shown']('.app-toast'),'scale notification displayed')
    assert h['read']("const t=document.querySelector('.app-toast').getBoundingClientRect(),f=document.querySelector('.settings-footer').getBoundingClientRect();return t.bottom<=f.top;"),'scale notification covers desktop Settings footer'
    h['request']('POST',f"/session/{h['session']}/window/rect",{'width':640,'height':480})
    assert h['read']("const f=document.querySelector('.settings-footer').getBoundingClientRect();return f.top>=0&&f.bottom<=innerHeight+1;"),'scaled settings footer clipped'
    assert h['read']("const t=document.querySelector('.app-toast')?.getBoundingClientRect(),f=document.querySelector('.settings-footer').getBoundingClientRect();return !t||t.bottom<=f.top;"),'scale notification covers narrow Settings footer'
    h['screenshot']('settings-review-scaled.png')
    # WebKitWebDriver's pointer coordinates are unreliable while the native
    # webview is zoomed. Exercise the real keyboard activation path instead.
    h['execute']("document.querySelector('[data-action=interface-scale-reset]').focus();return true;",idempotent=True)
    h['request']('POST',f"/session/{h['session']}/actions",{'actions':[{'type':'key','id':'zoom-reset','actions':[{'type':'keyDown','value':'\ue007'},{'type':'keyUp','value':'\ue007'}]}]})
    h['request']('POST',f"/session/{h['session']}/window/rect",{'width':1200,'height':780})
    h['wait'](lambda:h['read']("return Math.abs(innerWidth-1200)<2 && document.querySelector('[data-interface-scale-value]')?.textContent==='100%';"),'native webview resets to 100% zoom')
    if h['shown']('[data-action="dismiss-toast"]'):h['click']('[data-action="dismiss-toast"]')
    h['check']('all six Settings pages retain keyboard focus and visible navigation/footer at narrow, desktop and enlarged interface sizes')
    h['click']('[data-action="interface-scale-increase"]')
    h['wait'](lambda: 'interface-scale = 1.2' in config_file.read_text() and h['read']("return Math.abs(innerWidth-1000)<2;"), 'zoom applied and persisted')
    revision = h['invoke']('load_config')['revision']
    h['invoke']('save_config_settings', profile=None, expectedRevision=revision, updates=[{'key':'interface-scale','values':[]}])
    h['wait'](lambda: h['read']("return Math.abs(innerWidth-1200)<2 && document.querySelector('[data-interface-scale-value]')?.textContent==='100%';"), 'removing the config override restores native zoom')
    assert 'interface-scale' not in config_file.read_text()
    if h['shown']('[data-action="dismiss-toast"]'):h['click']('[data-action="dismiss-toast"]')
    h['check']('clearing a persisted zoom restores the actual webview and Settings to 100%')
    review_enlarged_settings(h, pages)
    h['click']('[data-settings-page="appearance"]')
    select_appearance_page(h, 'themes')
