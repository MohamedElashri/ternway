"""Visual and keyboard checks for workspace actions in native WebKit."""

import json

from native_sidebar_review import painted_layout
from native_ui_review import select_preference, select_theme


DOCK_FILES = '.workspace-nav [data-action="dock-files"]'
TERMINAL_VIEW = '.workspace-nav [data-view="terminal"]'
FILES_VIEW = '.workspace-nav [data-view="files"]'
RECONNECT = '[data-action="reconnect-terminal"]'
OPEN_TERMINAL = '.terminal-empty [data-action="new-terminal"]'
MANAGE = '.library-navigation[aria-label="Manage"] button'
UTILITIES = '.library-navigation[aria-label="Utilities"] button'

# Resolve colors in WebKit, including color-mix() and translucent backgrounds.
BUTTON_METRICS = """
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const context = canvas.getContext('2d', {willReadFrequently: true});
    const paint = colors => {
        context.clearRect(0, 0, 1, 1);
        for (const color of colors) {
            context.fillStyle = color;
            context.fillRect(0, 0, 1, 1);
        }
        return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const luminance = rgb => rgb.map(value => {
        const channel = value / 255;
        return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [.2126, .7152, .0722][index], 0);
    const contrast = (a, b) => {
        const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (values[0] + .05) / (values[1] + .05);
    };
    const metrics = button => {
        const style = getComputedStyle(button);
        const rect = button.getBoundingClientRect();
        const ancestors = [];
        for (let parent = button.parentElement; parent; parent = parent.parentElement) {
            ancestors.unshift(getComputedStyle(parent).backgroundColor);
        }
        const outside = ['#fff', ...ancestors];
        const inside = [...outside, style.backgroundColor];
        const label = button.querySelector('span') ?? [...button.childNodes].find(
            node => node.nodeType === Node.TEXT_NODE && node.textContent.trim()
        );
        const labelStyle = label?.nodeType === Node.ELEMENT_NODE ? getComputedStyle(label) : style;
        const text = document.createRange();
        if (label) text.selectNodeContents(label);
        const bounds = text.getBoundingClientRect();
        const hasText = bounds.width > 0 && bounds.height > 0;
        const icon = button.querySelector('.icon');
        const ink = hasText ? labelStyle.color : getComputedStyle(icon ?? button).color;
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        // Check vertical clipping down the center, clear of WebKit's overlay scrollbar.
        const hitPoints = [[x, y], [x, rect.top + 3], [x, rect.bottom - 3]];
        const blocked = hitPoints.flatMap(([px, py]) => {
            const target = document.elementFromPoint(px, py);
            return button.contains(target) ? [] : [{x: px, y: py, target: target?.tagName, classes: target?.getAttribute('class')}];
        });
        const outlineBackdrop = parseFloat(style.outlineOffset) < 0 ? inside : outside;
        const border = parseFloat(style.borderTopWidth) > 0 && style.borderTopStyle !== 'none';
        return {
            name: button.getAttribute('aria-label') || button.textContent.trim(),
            hasText,
            textFits: !hasText || (bounds.left >= rect.left - 1 && bounds.right <= rect.right + 1 &&
                bounds.top >= rect.top - 1 && bounds.bottom <= rect.bottom + 1 &&
                (label.nodeType !== Node.ELEMENT_NODE || label.scrollWidth <= label.clientWidth + 1)),
            fontSize: parseFloat(labelStyle.fontSize),
            x, y, width: rect.width, height: rect.height,
            blocked,
            hovered: button.matches(':hover'),
            focused: document.activeElement === button && button.matches(':focus-visible'),
            outlineWidth: style.outlineStyle === 'none' ? 0 : parseFloat(style.outlineWidth),
            outlineContrast: contrast(paint([...outlineBackdrop, style.outlineColor]), paint(outlineBackdrop)),
            border,
            boundaryContrast: Math.max(contrast(paint(inside), paint(outside)),
                border ? contrast(paint([...inside, style.borderTopColor]), paint(outside)) : 1),
            inkContrast: contrast(paint([...inside, ink]), paint(inside)),
            primary: button.classList.contains('button-primary'),
        };
    };
    return arguments[0].map(selector => [...document.querySelectorAll(selector)]
        .filter(button => button.getClientRects().length).map(metrics));
"""


def quality(h, *selectors, text=True, boundary=True, font_size=13):
    # Measure the requested state after CSS has finished interpolating the palette.
    h['wait'](lambda: h['read']("""
        return arguments[0].every(selector => [...document.querySelectorAll(selector)].every(button =>
            !button.getAnimations().some(animation => animation instanceof CSSTransition &&
                (animation.pending || animation.playState === 'running'))));
    """, selectors), 'workspace button transitions finish')
    groups = h['read'](BUTTON_METRICS, selectors)
    for selector, buttons in zip(selectors, groups, strict=True):
        assert buttons, f'No rendered button matches {selector}'
        for button in buttons:
            assert button['name'] and not button['blocked'], (selector, button)
            assert button['width'] >= 24 and button['height'] >= 24, (selector, button)
            assert button['hasText'] == text and button['textFits'], (selector, button)
            if text:
                assert button['fontSize'] >= font_size - 0.1, (selector, button)
            assert button['inkContrast'] >= (4.5 if text else 3), (selector, button)
            if boundary:
                assert button['border'] and button['boundaryContrast'] >= 3, (selector, button)
    return [button for group in groups for button in group]


def press_key(h, key, *, backwards=False):
    actions = [{'type': phase, 'value': key} for phase in ('keyDown', 'keyUp')]
    if backwards:
        actions = [{'type': 'keyDown', 'value': '\ue008'}, *actions, {'type': 'keyUp', 'value': '\ue008'}]
    h['request']('POST', f"/session/{h['session']}/actions", {'actions': [
        {'type': 'key', 'id': 'workspace-actions-keyboard', 'actions': actions},
    ]})


def keyboard_focus(h, anchor, selector, *, backwards=False):
    # Use a nearby control as the starting point. WebDriver sends the actual Tab.
    assert h['execute']("""
        const anchor = [...document.querySelectorAll(arguments[0])].find(el => el.getClientRects().length);
        anchor?.focus();
        return !!anchor && document.activeElement === anchor;
    """, anchor), anchor
    press_key(h, '\ue004', backwards=backwards)
    button, = quality(h, selector, boundary=False)
    assert button['focused'] and button['outlineWidth'] >= 2 and button['outlineContrast'] >= 3, button
    return button


def review_hover(h, selector):
    def move_pointer(x, y):
        h['request']('POST', f"/session/{h['session']}/actions", {'actions': [
            {'type': 'pointer', 'id': 'workspace-actions-hover', 'parameters': {'pointerType': 'mouse'},
             'actions': [{'type': 'pointerMove', 'x': int(x), 'y': int(y)}]},
        ]})

    before, = quality(h, selector)
    move_pointer(before['x'], before['y'])
    h['wait'](lambda: h['read'](BUTTON_METRICS, [selector])[0][0]['hovered'], 'pointer reaches the workspace action')
    after, = quality(h, selector, boundary=False)
    assert all(abs(after[key] - before[key]) <= 0.5 for key in ('x', 'y', 'width', 'height')), (before, after)
    move_pointer(5, 5)


def review_recovery(h, selector, screenshot):
    h['wait'](lambda: h['shown'](selector), 'terminal recovery action appears')
    button, = quality(h, selector, boundary=False)
    assert button['primary'], button
    if selector == OPEN_TERMINAL:
        assert button['name'] == 'Open terminal' and button['height'] >= 38, button
    h['screenshot'](screenshot)


def review_library(h):
    rail = '.management-rail'

    def set_text_size(size):
        h['click'](f'{rail} [data-action="credential-settings"]')
        h['click']('[data-settings-page="appearance"]')
        select_preference(h, 'interface-text-size', size)
        h['wait'](lambda: h['read']("""
            return Math.abs(parseFloat(getComputedStyle(document.documentElement).fontSize) - arguments[0]) < 0.1;
        """, 16 * int(size) / 100), 'management sidebar text size applies')
        h['click']('.modal-settings [data-action="close-modal"]')
        painted_layout(h, lambda: not h['shown']('.modal-settings'), 'Hosts sidebar is repainted after closing Settings')

    for size, font_size in [('100', 13), ('130', 16.9)]:
        if size == '130':
            set_text_size(size)
        painted_layout(h, lambda: h['shown'](rail), 'Hosts management sidebar is visible')
        h['screenshot'](f'workspace-actions-library-{size}.png')
        geometry = h['read']("""
            const rail = document.querySelector(arguments[0]);
            const left = rail.getBoundingClientRect().left + rail.clientLeft;
            const right = left + rail.clientWidth;
            const clipped = [...rail.querySelectorAll('.utility-link')].filter(button => {
                const bounds = button.getBoundingClientRect();
                return bounds.left < left || bounds.right > right;
            }).map(button => button.getAttribute('aria-label'));
            return {scrollWidth: rail.scrollWidth, clientWidth: rail.clientWidth, clipped};
        """, rail)
        assert geometry['scrollWidth'] <= geometry['clientWidth'] and not geometry['clipped'], (size, geometry)
        quality(h, f'{rail} {MANAGE}', f'{rail} {UTILITIES}', font_size=font_size)
    set_text_size('100')
    h['check']('Hosts sidebar shows complete button borders and labels without horizontal scrolling at 100% and 130% text')


def review_desktop(h):
    original_theme = h['read']("return document.querySelector('#app').dataset.colorTheme;")
    controls = (MANAGE, UTILITIES, DOCK_FILES, RECONNECT)

    def appearance():
        h['click']('[data-action="credential-settings"]')
        h['click']('[data-settings-page="appearance"]')

    def close_appearance():
        h['click']('.modal-settings [data-action="close-modal"]')
        painted_layout(h, lambda: not h['shown']('.modal-settings'), 'workspace is repainted after closing Settings')

    def theme(theme_id):
        appearance()
        select_theme(h, theme_id)
        h['wait'](lambda: h['read']("return document.querySelector('#app').dataset.colorTheme;") == theme_id,
                  f'workspace uses {theme_id}')
        close_appearance()

    evidence = {}
    for theme_id in ('ternway-dark', 'ternway-light', 'github-dark-dimmed'):
        theme(theme_id)
        evidence[theme_id] = quality(h, *controls)
        review_hover(h, DOCK_FILES)
        evidence[f'{theme_id}-keyboard-focus'] = [
            keyboard_focus(h, '.rail-foot-controls [data-sidebar-reset]', MANAGE + '[data-library-page="hosts"]'),
            keyboard_focus(h, '.workspace-nav .workspace-tools', DOCK_FILES),
        ]
        h['screenshot'](f'workspace-actions-{theme_id}.png')

    appearance()
    select_preference(h, 'interface-text-size', '130')
    h['wait'](lambda: h['read']("return Math.abs(parseFloat(getComputedStyle(document.documentElement).fontSize) - 20.8) < 0.1;"),
              'workspace enlarged text is applied')
    close_appearance()
    evidence['enlarged-text'] = quality(h, MANAGE + '[data-library-page="forwarding"]',
                                       UTILITIES + '[data-library-page="monitor"]',
                                       DOCK_FILES, RECONNECT, font_size=16.9)
    h['screenshot']('workspace-actions-enlarged-text.png')
    appearance()
    select_preference(h, 'interface-text-size', '100')
    h['wait'](lambda: h['read']("return getComputedStyle(document.documentElement).fontSize;") == '16px',
              'original text size is restored')
    close_appearance()
    theme(original_theme)

    terminal_id = h['read']("return document.querySelector('[data-terminal-surface]').dataset.terminalSurface;")
    keyboard_focus(h, '.workspace-nav .workspace-tools', DOCK_FILES)
    press_key(h, '\ue007')
    h['wait'](lambda: h['shown']('.dock-files [data-file-drop]') and h['shown'](DOCK_FILES + '[aria-pressed="true"]'),
              'keyboard Dock Files opens both panes and keeps the button pressed')
    pressed, = quality(h, DOCK_FILES, boundary=False)
    assert pressed['focused'], pressed
    press_key(h, '\ue007')
    h['wait'](lambda: h['shown'](TERMINAL_VIEW + '[aria-current="page"]') and not h['shown']('.dock-layout'),
              'keyboard activation on the same button returns to full Terminal')
    released, = quality(h, DOCK_FILES + '[aria-pressed="false"]', boundary=False)
    assert pressed['name'] == released['name'] == 'Dock Files', (pressed, released)
    evidence['dock-pressed'] = pressed
    evidence['dock-released'] = released
    h['click'](FILES_VIEW)
    h['wait'](lambda: h['shown']('[data-file-drop]') and not h['shown']('.dock-layout'), 'Files opens without a dock')
    h['click'](DOCK_FILES)
    h['wait'](lambda: h['shown']('.dock-files [data-file-drop]'), 'Dock Files also opens from full Files')
    h['click'](FILES_VIEW)
    h['wait'](lambda: h['shown'](FILES_VIEW + '[aria-current="page"]') and not h['shown']('.dock-layout'),
              'Files expands from the split with one click')
    h['click'](DOCK_FILES)
    h['wait'](lambda: h['shown']('.dock-files [data-file-drop]'), 'Dock Files reopens both panes')
    h['click'](TERMINAL_VIEW)
    h['wait'](lambda: h['read']("return document.querySelector('[data-terminal-surface]')?.dataset.terminalSurface;") == terminal_id,
              'dock toggle retains the same terminal session')

    (h['artifacts'] / 'workspace-actions.json').write_text(json.dumps(evidence, indent=2))
    h['check']('workspace actions retain contrast, stable hover geometry, visible keyboard focus and complete labels in light and dark themes and enlarged text')
    h['check']('Terminal, Files and Dock Files stay reachable with pointer and keyboard and preserve the terminal session')


def review_compact(h):
    manage = '.compact-library ' + MANAGE + '[data-library-page="hosts"]'
    utilities = '.compact-library ' + UTILITIES + '[data-library-page="snippets"]'
    painted_layout(h, lambda: h['shown'](manage) and h['shown'](utilities), 'compact sidebar and its actions have repainted')
    buttons = quality(h, manage, utilities, text=False) + quality(h, DOCK_FILES)
    assert [button['name'] for button in buttons] == ['Hosts', 'Snippets', 'Dock Files'], buttons
    quality(h, RECONNECT)
    h['screenshot']('workspace-actions-compact.png')
    h['check']('compact workspace keeps named icon controls, the Dock Files label and reconnect reachable without clipping')
