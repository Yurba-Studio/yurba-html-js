// Runs while the startup snapshot is built, so natives may only be called inside functions.
'use strict';
(function (global) {
  const lh = global.__yh;

  const defProp = Object.defineProperty;
  const defGetter = (obj, name, get, set) => defProp(obj, name, { get, set, configurable: true, enumerable: true });
  const defValue = (obj, name, value) => defProp(obj, name, { value, writable: true, configurable: true, enumerable: false });

  const { mapOf, parseDecls, serializeDecls, isIndexKey, sheetChanged } = lh.cssom;
  const CSD = lh.cssom.CSSStyleDeclaration;

  const ComputedStyle = lh.ComputedStyle;
  const DOMException = global.DOMException;

  const KEY = lh.privateSymbol('cssom');

  const illegal = () => new TypeError('Illegal constructor');

  // dashed and Webkit names are derived from these
  const STYLE_PROPS = (
    'accentColor additiveSymbols alignContent alignItems alignSelf alignmentBaseline all anchorName anchorScope animation ' +
    'animationComposition animationDelay animationDirection animationDuration animationFillMode animationIterationCount ' +
    'animationName animationPlayState animationRange animationRangeEnd animationRangeStart animationTimeline ' +
    'animationTimingFunction animationTrigger appRegion appearance ascentOverride aspectRatio backdropFilter ' +
    'backfaceVisibility background backgroundAttachment backgroundBlendMode backgroundClip backgroundColor backgroundImage ' +
    'backgroundOrigin backgroundPosition backgroundPositionX backgroundPositionY backgroundRepeat backgroundSize ' +
    'basePalette baselineShift baselineSource blockSize border borderBlock borderBlockColor borderBlockEnd ' +
    'borderBlockEndColor borderBlockEndStyle borderBlockEndWidth borderBlockStart borderBlockStartColor ' +
    'borderBlockStartStyle borderBlockStartWidth borderBlockStyle borderBlockWidth borderBottom borderBottomColor ' +
    'borderBottomLeftRadius borderBottomRightRadius borderBottomStyle borderBottomWidth borderCollapse borderColor ' +
    'borderEndEndRadius borderEndStartRadius borderImage borderImageOutset borderImageRepeat borderImageSlice ' +
    'borderImageSource borderImageWidth borderInline borderInlineColor borderInlineEnd borderInlineEndColor ' +
    'borderInlineEndStyle borderInlineEndWidth borderInlineStart borderInlineStartColor borderInlineStartStyle ' +
    'borderInlineStartWidth borderInlineStyle borderInlineWidth borderLeft borderLeftColor borderLeftStyle borderLeftWidth ' +
    'borderRadius borderRight borderRightColor borderRightStyle borderRightWidth borderShape borderSpacing ' +
    'borderStartEndRadius borderStartStartRadius borderStyle borderTop borderTopColor borderTopLeftRadius ' +
    'borderTopRightRadius borderTopStyle borderTopWidth borderWidth bottom boxDecorationBreak boxShadow boxSizing ' +
    'breakAfter breakBefore breakInside bufferedRendering captionSide caretAnimation caretColor caretShape clear clip ' +
    'clipPath clipRule color colorInterpolation colorInterpolationFilters colorRendering colorScheme columnCount ' +
    'columnFill columnGap columnHeight columnRule columnRuleBreak columnRuleColor columnRuleInset columnRuleInsetCap ' +
    'columnRuleInsetCapEnd columnRuleInsetCapStart columnRuleInsetEnd columnRuleInsetJunction columnRuleInsetJunctionEnd ' +
    'columnRuleInsetJunctionStart columnRuleInsetStart columnRuleStyle columnRuleVisibilityItems columnRuleWidth ' +
    'columnSpan columnWidth columnWrap columns contain containIntrinsicBlockSize containIntrinsicHeight ' +
    'containIntrinsicInlineSize containIntrinsicSize containIntrinsicWidth container containerName containerType content ' +
    'contentVisibility cornerBlockEndShape cornerBlockStartShape cornerBottomLeftShape cornerBottomRightShape ' +
    'cornerBottomShape cornerEndEndShape cornerEndStartShape cornerInlineEndShape cornerInlineStartShape cornerLeftShape ' +
    'cornerRightShape cornerShape cornerStartEndShape cornerStartStartShape cornerTopLeftShape cornerTopRightShape ' +
    'cornerTopShape counterIncrement counterReset counterSet cursor cx cy d descentOverride direction display ' +
    'dominantBaseline dynamicRangeLimit emptyCells epubCaptionSide epubTextCombine epubTextEmphasis epubTextEmphasisColor ' +
    'epubTextEmphasisStyle epubTextOrientation epubTextTransform epubWordBreak epubWritingMode fallback fieldSizing fill ' +
    'fillOpacity fillRule filter flex flexBasis flexDirection flexFlow flexGrow flexLineCount flexShrink flexWrap float ' +
    'floodColor floodOpacity font fontDisplay fontFamily fontFeatureSettings fontKerning fontLanguageOverride ' +
    'fontOpticalSizing fontPalette fontSize fontSizeAdjust fontStretch fontStyle fontSynthesis fontSynthesisSmallCaps ' +
    'fontSynthesisStyle fontSynthesisWeight fontVariant fontVariantAlternates fontVariantCaps fontVariantEastAsian ' +
    'fontVariantEmoji fontVariantLigatures fontVariantNumeric fontVariantPosition fontVariationSettings fontWeight ' +
    'forcedColorAdjust frameSizing gap grid gridArea gridAutoColumns gridAutoFlow gridAutoRows gridColumn gridColumnEnd ' +
    'gridColumnGap gridColumnStart gridGap gridRow gridRowEnd gridRowGap gridRowStart gridTemplate gridTemplateAreas ' +
    'gridTemplateColumns gridTemplateRows height hyphenateCharacter hyphenateLimitChars hyphens imageOrientation ' +
    'imageRendering inherits initialLetter initialValue inlineSize inset insetBlock insetBlockEnd insetBlockStart ' +
    'insetInline insetInlineEnd insetInlineStart interactivity interestDelay interestDelayEnd interestDelayStart ' +
    'interpolateSize isolation justifyContent justifyItems justifySelf left letterSpacing lightingColor lineBreak ' +
    'lineGapOverride lineHeight listStyle listStyleImage listStylePosition listStyleType margin marginBlock marginBlockEnd ' +
    'marginBlockStart marginBottom marginInline marginInlineEnd marginInlineStart marginLeft marginRight marginTop ' +
    'marginTrim marker markerEnd markerMid markerStart mask maskClip maskComposite maskImage maskMode maskOrigin ' +
    'maskPosition maskRepeat maskSize maskType mathDepth mathShift mathStyle maxBlockSize maxHeight maxInlineSize maxWidth ' +
    'minBlockSize minHeight minInlineSize minWidth mixBlendMode navigation negative objectFit objectPosition objectViewBox ' +
    'offset offsetAnchor offsetDistance offsetPath offsetPosition offsetRotate opacity order orphans outline outlineColor ' +
    'outlineOffset outlineStyle outlineWidth overflow overflowAnchor overflowBlock overflowClipMargin overflowInline ' +
    'overflowWrap overflowX overflowY overlay overrideColors overscrollBehavior overscrollBehaviorBlock ' +
    'overscrollBehaviorInline overscrollBehaviorX overscrollBehaviorY pad padding paddingBlock paddingBlockEnd ' +
    'paddingBlockStart paddingBottom paddingInline paddingInlineEnd paddingInlineStart paddingLeft paddingRight paddingTop ' +
    'page pageBreakAfter pageBreakBefore pageBreakInside pageMarginSafety pageOrientation paintOrder perspective ' +
    'perspectiveOrigin placeContent placeItems placeSelf pointerEvents position positionAnchor positionArea positionTry ' +
    'positionTryFallbacks positionTryOrder positionVisibility prefix printColorAdjust quotes r range readingFlow ' +
    'readingOrder resize result right rotate rowGap rowRule rowRuleBreak rowRuleColor rowRuleInset rowRuleInsetCap ' +
    'rowRuleInsetCapEnd rowRuleInsetCapStart rowRuleInsetEnd rowRuleInsetJunction rowRuleInsetJunctionEnd ' +
    'rowRuleInsetJunctionStart rowRuleInsetStart rowRuleStyle rowRuleVisibilityItems rowRuleWidth rubyAlign rubyOverhang ' +
    'rubyPosition rule ruleBreak ruleColor ruleInset ruleInsetCap ruleInsetEnd ruleInsetJunction ruleInsetStart ' +
    'ruleOverlap ruleStyle ruleVisibilityItems ruleWidth rx ry scale scrollAxisLock scrollBehavior scrollInitialTarget ' +
    'scrollMargin scrollMarginBlock scrollMarginBlockEnd scrollMarginBlockStart scrollMarginBottom scrollMarginInline ' +
    'scrollMarginInlineEnd scrollMarginInlineStart scrollMarginLeft scrollMarginRight scrollMarginTop scrollMarkerGroup ' +
    'scrollPadding scrollPaddingBlock scrollPaddingBlockEnd scrollPaddingBlockStart scrollPaddingBottom ' +
    'scrollPaddingInline scrollPaddingInlineEnd scrollPaddingInlineStart scrollPaddingLeft scrollPaddingRight ' +
    'scrollPaddingTop scrollSnapAlign scrollSnapStop scrollSnapType scrollTargetGroup scrollTimeline scrollTimelineAxis ' +
    'scrollTimelineName scrollbarColor scrollbarGutter scrollbarWidth shapeImageThreshold shapeMargin shapeOutside ' +
    'shapeRendering size sizeAdjust speak speakAs src stopColor stopOpacity stroke strokeDasharray strokeDashoffset ' +
    'strokeLinecap strokeLinejoin strokeMiterlimit strokeOpacity strokeWidth suffix symbols syntax system tabSize ' +
    'tableLayout textAlign textAlignLast textAnchor textAutospace textBox textBoxEdge textBoxTrim textCombineUpright ' +
    'textDecoration textDecorationColor textDecorationInset textDecorationLine textDecorationSkipInk ' +
    'textDecorationStyle textDecorationThickness textEmphasis textEmphasisColor textEmphasisPosition textEmphasisStyle ' +
    'textFit textIndent textJustify textOrientation textOverflow textRendering textShadow textSizeAdjust textSpacingTrim ' +
    'textTransform textUnderlineOffset textUnderlinePosition textWrap textWrapMode textWrapStyle timelineScope ' +
    'timelineTrigger timelineTriggerActivationRange timelineTriggerActivationRangeEnd timelineTriggerActivationRangeStart ' +
    'timelineTriggerActiveRange timelineTriggerActiveRangeEnd timelineTriggerActiveRangeStart timelineTriggerName ' +
    'timelineTriggerSource top touchAction transform transformBox transformOrigin transformStyle transition ' +
    'transitionBehavior transitionDelay transitionDuration transitionProperty transitionTimingFunction translate ' +
    'triggerScope types unicodeBidi unicodeRange userSelect vectorEffect verticalAlign viewTimeline viewTimelineAxis ' +
    'viewTimelineInset viewTimelineName viewTransitionClass viewTransitionGroup viewTransitionName viewTransitionScope ' +
    'visibility webkitAlignContent webkitAlignItems webkitAlignSelf webkitAnimation webkitAnimationDelay ' +
    'webkitAnimationDirection webkitAnimationDuration webkitAnimationFillMode webkitAnimationIterationCount ' +
    'webkitAnimationName webkitAnimationPlayState webkitAnimationTimingFunction webkitAppRegion webkitAppearance ' +
    'webkitBackfaceVisibility webkitBackgroundClip webkitBackgroundOrigin webkitBackgroundSize webkitBorderAfter ' +
    'webkitBorderAfterColor webkitBorderAfterStyle webkitBorderAfterWidth webkitBorderBefore webkitBorderBeforeColor ' +
    'webkitBorderBeforeStyle webkitBorderBeforeWidth webkitBorderBottomLeftRadius webkitBorderBottomRightRadius ' +
    'webkitBorderEnd webkitBorderEndColor webkitBorderEndStyle webkitBorderEndWidth webkitBorderHorizontalSpacing ' +
    'webkitBorderImage webkitBorderRadius webkitBorderStart webkitBorderStartColor webkitBorderStartStyle ' +
    'webkitBorderStartWidth webkitBorderTopLeftRadius webkitBorderTopRightRadius webkitBorderVerticalSpacing ' +
    'webkitBoxAlign webkitBoxDecorationBreak webkitBoxDirection webkitBoxFlex webkitBoxOrdinalGroup webkitBoxOrient ' +
    'webkitBoxPack webkitBoxReflect webkitBoxShadow webkitBoxSizing webkitClipPath webkitColumnBreakAfter ' +
    'webkitColumnBreakBefore webkitColumnBreakInside webkitColumnCount webkitColumnGap webkitColumnRule ' +
    'webkitColumnRuleColor webkitColumnRuleStyle webkitColumnRuleWidth webkitColumnSpan webkitColumnWidth webkitColumns ' +
    'webkitFilter webkitFlex webkitFlexBasis webkitFlexDirection webkitFlexFlow webkitFlexGrow webkitFlexShrink ' +
    'webkitFlexWrap webkitFontFeatureSettings webkitFontSmoothing webkitHyphenateCharacter webkitJustifyContent ' +
    'webkitLineBreak webkitLineClamp webkitLocale webkitLogicalHeight webkitLogicalWidth webkitMarginAfter ' +
    'webkitMarginBefore webkitMarginEnd webkitMarginStart webkitMask webkitMaskBoxImage webkitMaskBoxImageOutset ' +
    'webkitMaskBoxImageRepeat webkitMaskBoxImageSlice webkitMaskBoxImageSource webkitMaskBoxImageWidth webkitMaskClip ' +
    'webkitMaskComposite webkitMaskImage webkitMaskOrigin webkitMaskPosition webkitMaskPositionX webkitMaskPositionY ' +
    'webkitMaskRepeat webkitMaskSize webkitMaxLogicalHeight webkitMaxLogicalWidth webkitMinLogicalHeight ' +
    'webkitMinLogicalWidth webkitOpacity webkitOrder webkitPaddingAfter webkitPaddingBefore webkitPaddingEnd ' +
    'webkitPaddingStart webkitPerspective webkitPerspectiveOrigin webkitPerspectiveOriginX webkitPerspectiveOriginY ' +
    'webkitPrintColorAdjust webkitRtlOrdering webkitRubyPosition webkitShapeImageThreshold webkitShapeMargin ' +
    'webkitShapeOutside webkitTapHighlightColor webkitTextCombine webkitTextDecorationsInEffect webkitTextEmphasis ' +
    'webkitTextEmphasisColor webkitTextEmphasisPosition webkitTextEmphasisStyle webkitTextFillColor webkitTextOrientation ' +
    'webkitTextSecurity webkitTextSizeAdjust webkitTextStroke webkitTextStrokeColor webkitTextStrokeWidth webkitTransform ' +
    'webkitTransformOrigin webkitTransformOriginX webkitTransformOriginY webkitTransformOriginZ webkitTransformStyle ' +
    'webkitTransition webkitTransitionDelay webkitTransitionDuration webkitTransitionProperty ' +
    'webkitTransitionTimingFunction webkitUserDrag webkitUserModify webkitUserSelect webkitWritingMode whiteSpace ' +
    'whiteSpaceCollapse widows width willChange windowDrag wordBreak wordSpacing wordWrap writingMode x y zIndex zoom').split(' ');

  // matches Chrome's order and initial values; currentcolor means the element's color
  const COMPUTED_PROPS = (
    'accent-color align-content align-items align-self alignment-baseline anchor-name anchor-scope ' +
    'animation-composition animation-delay animation-direction animation-duration animation-fill-mode ' +
    'animation-iteration-count animation-name animation-play-state animation-range-end animation-range-start ' +
    'animation-timeline animation-timing-function animation-trigger app-region appearance aspect-ratio backdrop-filter ' +
    'backface-visibility background-attachment background-blend-mode background-clip background-color background-image ' +
    'background-origin background-position background-repeat background-size baseline-shift baseline-source block-size ' +
    'border-block-end-color border-block-end-style border-block-end-width border-block-start-color ' +
    'border-block-start-style border-block-start-width border-bottom-color border-bottom-left-radius ' +
    'border-bottom-right-radius border-bottom-style border-bottom-width border-collapse border-end-end-radius ' +
    'border-end-start-radius border-image-outset border-image-repeat border-image-slice border-image-source ' +
    'border-image-width border-inline-end-color border-inline-end-style border-inline-end-width ' +
    'border-inline-start-color border-inline-start-style border-inline-start-width border-left-color border-left-style ' +
    'border-left-width border-right-color border-right-style border-right-width border-shape border-start-end-radius ' +
    'border-start-start-radius border-top-color border-top-left-radius border-top-right-radius border-top-style ' +
    'border-top-width bottom box-decoration-break box-shadow box-sizing break-after break-before break-inside ' +
    'buffered-rendering caption-side caret-animation caret-color caret-shape clear clip clip-path clip-rule color ' +
    'color-interpolation color-interpolation-filters color-rendering color-scheme column-count column-fill column-gap ' +
    'column-height column-rule-break column-rule-color column-rule-inset-cap-end column-rule-inset-cap-start ' +
    'column-rule-inset-junction-end column-rule-inset-junction-start column-rule-style column-rule-visibility-items ' +
    'column-rule-width column-span column-width column-wrap contain contain-intrinsic-block-size ' +
    'contain-intrinsic-height contain-intrinsic-inline-size contain-intrinsic-size contain-intrinsic-width ' +
    'container-name container-type content content-visibility corner-bottom-left-shape corner-bottom-right-shape ' +
    'corner-end-end-shape corner-end-start-shape corner-start-end-shape corner-start-start-shape corner-top-left-shape ' +
    'corner-top-right-shape counter-increment counter-reset counter-set cursor cx cy d direction display ' +
    'dominant-baseline dynamic-range-limit empty-cells field-sizing fill fill-opacity fill-rule filter flex-basis ' +
    'flex-direction flex-grow flex-line-count flex-shrink flex-wrap float flood-color flood-opacity font-family ' +
    'font-feature-settings font-kerning font-language-override font-optical-sizing font-palette font-size ' +
    'font-size-adjust font-stretch font-style font-synthesis-small-caps font-synthesis-style font-synthesis-weight ' +
    'font-variant font-variant-alternates font-variant-caps font-variant-east-asian font-variant-emoji ' +
    'font-variant-ligatures font-variant-numeric font-variant-position font-variation-settings font-weight ' +
    'forced-color-adjust frame-sizing grid-auto-columns grid-auto-flow grid-auto-rows grid-column-end ' +
    'grid-column-start grid-row-end grid-row-start grid-template-areas grid-template-columns grid-template-rows height ' +
    'hyphenate-character hyphenate-limit-chars hyphens image-orientation image-rendering initial-letter inline-size ' +
    'inset-block-end inset-block-start inset-inline-end inset-inline-start interactivity interest-delay-end ' +
    'interest-delay-start interpolate-size isolation justify-content justify-items justify-self left letter-spacing ' +
    'lighting-color line-break line-height list-style-image list-style-position list-style-type margin-block-end ' +
    'margin-block-start margin-bottom margin-inline-end margin-inline-start margin-left margin-right margin-top ' +
    'margin-trim marker-end marker-mid marker-start mask-clip mask-composite mask-image mask-mode mask-origin ' +
    'mask-position mask-repeat mask-size mask-type math-depth math-shift math-style max-block-size max-height ' +
    'max-inline-size max-width min-block-size min-height min-inline-size min-width mix-blend-mode object-fit ' +
    'object-position object-view-box offset-anchor offset-distance offset-path offset-position offset-rotate opacity ' +
    'order orphans outline-color outline-offset outline-style outline-width overflow-anchor overflow-block ' +
    'overflow-clip-margin overflow-inline overflow-wrap overflow-x overflow-y overlay overscroll-behavior-block ' +
    'overscroll-behavior-inline overscroll-behavior-x overscroll-behavior-y padding-block-end padding-block-start ' +
    'padding-bottom padding-inline-end padding-inline-start padding-left padding-right padding-top paint-order ' +
    'perspective perspective-origin pointer-events position position-anchor position-area position-try-fallbacks ' +
    'position-try-order position-visibility print-color-adjust quotes r reading-flow reading-order resize right rotate ' +
    'row-gap row-rule-break row-rule-color row-rule-inset-cap-end row-rule-inset-cap-start row-rule-inset-junction-end ' +
    'row-rule-inset-junction-start row-rule-style row-rule-visibility-items row-rule-width ruby-align ruby-overhang ' +
    'ruby-position rule-overlap rx ry scale scroll-axis-lock scroll-behavior scroll-initial-target ' +
    'scroll-margin-block-end scroll-margin-block-start scroll-margin-bottom scroll-margin-inline-end ' +
    'scroll-margin-inline-start scroll-margin-left scroll-margin-right scroll-margin-top scroll-marker-group ' +
    'scroll-padding-block-end scroll-padding-block-start scroll-padding-bottom scroll-padding-inline-end ' +
    'scroll-padding-inline-start scroll-padding-left scroll-padding-right scroll-padding-top scroll-snap-align ' +
    'scroll-snap-stop scroll-snap-type scroll-target-group scroll-timeline-axis scroll-timeline-name scrollbar-color ' +
    'scrollbar-gutter scrollbar-width shape-image-threshold shape-margin shape-outside shape-rendering speak ' +
    'stop-color stop-opacity stroke stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin ' +
    'stroke-miterlimit stroke-opacity stroke-width tab-size table-layout text-align text-align-last text-anchor ' +
    'text-autospace text-box-edge text-box-trim text-combine-upright text-decoration text-decoration-color ' +
    'text-decoration-inset text-decoration-line text-decoration-skip-ink text-decoration-style ' +
    'text-decoration-thickness text-emphasis-color text-emphasis-position text-emphasis-style text-fit text-indent ' +
    'text-justify text-orientation text-overflow text-rendering text-shadow text-size-adjust text-spacing-trim ' +
    'text-transform text-underline-offset text-underline-position text-wrap-mode text-wrap-style timeline-scope ' +
    'timeline-trigger-activation-range-end timeline-trigger-activation-range-start timeline-trigger-active-range-end ' +
    'timeline-trigger-active-range-start timeline-trigger-name timeline-trigger-source top touch-action transform ' +
    'transform-box transform-origin transform-style transition-behavior transition-delay transition-duration ' +
    'transition-property transition-timing-function translate trigger-scope unicode-bidi user-select vector-effect ' +
    'vertical-align view-timeline-axis view-timeline-inset view-timeline-name view-transition-class ' +
    'view-transition-group view-transition-name view-transition-scope visibility white-space-collapse widows width ' +
    'will-change window-drag word-break word-spacing writing-mode x y z-index zoom -webkit-border-horizontal-spacing ' +
    '-webkit-border-image -webkit-border-vertical-spacing -webkit-box-align -webkit-box-decoration-break ' +
    '-webkit-box-direction -webkit-box-flex -webkit-box-ordinal-group -webkit-box-orient -webkit-box-pack ' +
    '-webkit-box-reflect -webkit-font-smoothing -webkit-line-break -webkit-line-clamp -webkit-locale ' +
    '-webkit-mask-box-image -webkit-mask-box-image-outset -webkit-mask-box-image-repeat -webkit-mask-box-image-slice ' +
    '-webkit-mask-box-image-source -webkit-mask-box-image-width -webkit-mask-position-x -webkit-mask-position-y ' +
    '-webkit-rtl-ordering -webkit-ruby-position -webkit-tap-highlight-color -webkit-text-combine ' +
    '-webkit-text-decorations-in-effect -webkit-text-fill-color -webkit-text-orientation -webkit-text-security ' +
    '-webkit-text-stroke-color -webkit-text-stroke-width -webkit-user-drag -webkit-user-modify -webkit-writing-mode').split(' ');

  const COMPUTED_INITIAL = (
    'auto|normal|normal|auto|auto|none|none|replace|0s|normal|0s|none|1|none|running|normal|normal|auto|ease|none|none|' +
    'none|auto|none|visible|scroll|normal|border-box|rgba(0, 0, 0, 0)|none|padding-box|0% 0%|repeat|auto|0px|auto|auto|' +
    'currentcolor|none|0px|currentcolor|none|0px|currentcolor|0px|0px|none|0px|separate|0px|0px|0|stretch|100%|none|1|' +
    'currentcolor|none|0px|currentcolor|none|0px|currentcolor|none|0px|currentcolor|none|0px|none|0px|0px|currentcolor|' +
    '0px|0px|none|0px|auto|slice|none|content-box|auto|auto|auto|auto|top|auto|currentcolor|auto|none|auto|none|' +
    'nonzero|rgb(0, 0, 0)|srgb|linearrgb|auto|normal|auto|balance|normal|auto|normal|currentcolor|0px|0px|0px|0px|none|' +
    'normal|3px|none|auto|auto|none|none|none|none|none|none|none|normal|normal|visible|superellipse(1)|' +
    'superellipse(1)|superellipse(1)|superellipse(1)|superellipse(1)|superellipse(1)|superellipse(1)|superellipse(1)|' +
    'none|none|none|auto|0px|0px|none|ltr|inline|auto|no-limit|show|fixed|rgb(0, 0, 0)|1|nonzero|none|auto|row|0|1|1|' +
    'nowrap|none|rgb(0, 0, 0)|1|"Times New Roman"|normal|auto|normal|auto|normal|16px|none|100%|normal|auto|auto|auto|' +
    'normal|normal|normal|normal|normal|normal|normal|normal|normal|400|auto|auto|auto|row|auto|auto|auto|auto|auto|' +
    'none|none|none|auto|auto|auto|manual|from-image|auto|normal|auto|auto|auto|auto|auto|auto|normal|normal|' +
    'numeric-only|auto|normal|normal|auto|auto|normal|rgb(255, 255, 255)|auto|normal|none|outside|disc|0px|0px|0px|0px|' +
    '0px|0px|0px|0px|none|none|none|none|border-box|add|none|match-source|border-box|0% 0%|repeat|auto|luminance|0|' +
    'normal|normal|none|none|none|none|0px|0px|0px|0px|normal|fill|50% 50%|none|auto|0px|none|normal|auto 0deg|1|0|2|' +
    'currentcolor|0px|none|3px|auto|visible|0px|visible|normal|visible|visible|none|auto|auto|auto|auto|0px|0px|0px|' +
    '0px|0px|0px|0px|0px|normal|none|50% 50%|auto|static|normal|none|none|normal|anchor-visible|economy|auto|0px|' +
    'normal|0|none|auto|none|normal|normal|currentcolor|0px|0px|0px|0px|none|normal|3px|space-around|auto|over|' +
    'row-over-column|auto|auto|none|auto|auto|none|0px|0px|0px|0px|0px|0px|0px|0px|none|auto|auto|auto|auto|auto|auto|' +
    'auto|auto|none|normal|none|none|block|none|auto|auto|auto|0|0px|none|auto|normal|rgb(0, 0, 0)|1|none|none|0px|' +
    'butt|miter|4|1|1px|8|auto|start|auto|start|no-autospace|auto|none|none|none|currentcolor|0px|none|auto|solid|auto|' +
    'currentcolor|over|none|none|0px|auto|mixed|clip|auto|none|auto|normal|none|auto|auto|wrap|auto|none|normal|normal|' +
    'auto|auto|none|auto|auto|auto|none|view-box|50% 50%|flat|normal|0s|0s|all|ease|none|none|isolate|auto|none|' +
    'baseline|block|auto|none|none|normal|none|none|visible|collapse|2|auto|auto|none|normal|0px|horizontal-tb|0px|0px|' +
    'auto|1|0px|none|0px|stretch|slice|normal|0|1|horizontal|start|none|auto|auto|none|auto|none|0|stretch|0 fill|none|' +
    'auto|0%|0%|logical|before|rgba(0, 0, 0, 0.18)|none|none|currentcolor|vertical-right|none|currentcolor|0px|auto|' +
    'read-only|horizontal-tb').split('|');

  // camelCase -> dashed: cssFloat is float, webkitFoo -webkit-foo, epubFoo -epub-foo
  const dashOf = c => (c === 'cssFloat'
    ? 'float'
    : c.replace(/[A-Z]/g, m => '-' + m.toLowerCase()).replace(/^(webkit|epub)-/, '-$1-'));

  const knownProps = new Set();
  const propAliases = new Map();

  for (const c of STYLE_PROPS) {
    const d = dashOf(c);
    knownProps.add(d);
    propAliases.set(d, d);

    if (c.startsWith('webkit')) propAliases.set('W' + c.slice(1), d);

    if (!Object.prototype.hasOwnProperty.call(CSD.prototype, c)) {
      defGetter(CSD.prototype, c, function () {
        return this.getPropertyValue(d);
      }, function (v) {
        this.setProperty(d, v == null ? '' : v);
      });
    }
  }

  // custom properties keep their case; null for unknown names
  function propName(p) {
    p = String(p).trim();
    if (p.startsWith('--')) return p.length > 2 ? p : null;

    p = p.toLowerCase();
    return knownProps.has(p) ? p : null;
  }

  lh.cssPropName = propName;

  // other names are expandos: style.foo = 1 declares nothing
  const styleFallback = new Proxy({}, {
    get(t, k, r) {
      if (typeof k === 'symbol' || k in t) return Reflect.get(t, k, r);

      if (!(r instanceof CSD)) return undefined;
      if (isIndexKey(k)) return r.item(+k) || undefined;

      const d = propAliases.get(k);
      return d === undefined ? undefined : r.getPropertyValue(d);
    },

    set(t, k, v, r) {
      if (typeof k !== 'symbol' && !(k in t) && r instanceof CSD) {
        const d = propAliases.get(k);
        if (d !== undefined) {
          r.setProperty(d, v == null ? '' : v);
          return true;
        }
      }

      return Reflect.set(t, k, v, r);
    },

    has(t, k) { return k in t || (typeof k === 'string' && propAliases.has(k)); },
  });

  Object.setPrototypeOf(CSD.prototype, styleFallback);

  // a value comes from the engine, else is inherited, else is the initial value
  Object.setPrototypeOf(ComputedStyle.prototype, CSD.prototype);
  defValue(ComputedStyle.prototype, 'constructor', CSD);
  defProp(ComputedStyle.prototype, Symbol.toStringTag, { value: 'CSSStyleDeclaration', configurable: true });

  const computedIndex = new Map(COMPUTED_PROPS.map((n, i) => [n, i]));

  // captured from a div, whose unicode-bidi is isolate
  COMPUTED_INITIAL[computedIndex.get('unicode-bidi')] = 'normal';

  for (let i = 0; i < COMPUTED_PROPS.length; i++) {
    const name = COMPUTED_PROPS[i];
    defProp(ComputedStyle.prototype, i, { get() { return this._el ? name : undefined; }, configurable: true, enumerable: true });
  }

  // read once per task: loops over the indexes read length every iteration
  function customProps(cs) {
    if (!cs._el || cs._pseudo || !lh.customProps) return [];
    if (cs._customs) return cs._customs;

    cs._customs = lh.customProps(cs._el);
    lh.ownTimers.queueMicrotask(() => { cs._customs = null; });

    return cs._customs;
  }


  defGetter(ComputedStyle.prototype, 'length', function () {
    // an element in no document has no style
    if (!this._el || !lh.connected(this._el)) return 0;

    return COMPUTED_PROPS.length + customProps(this).length;
  });

  defValue(ComputedStyle.prototype, 'item', function item(i) {
    if (!this._el || !lh.connected(this._el)) return '';

    i = Number(i) >>> 0;

    return i < COMPUTED_PROPS.length ? COMPUTED_PROPS[i] : customProps(this)[i - COMPUTED_PROPS.length] || '';
  });

  defValue(ComputedStyle.prototype, Symbol.iterator, function () {
    return (this._el ? COMPUTED_PROPS.concat(customProps(this)) : [])[Symbol.iterator]();
  });

  const PSEUDO_OK = /^(::?(before|after|first-line|first-letter)|::(marker|placeholder|selection|backdrop|file-selector-button|grammar-error|spelling-error|target-text|view-transition|details-content|search-text|column|scroll-marker|scroll-marker-group|checkmark|picker-icon)|::highlight\(\s*-?[a-zA-Z_][\w-]*\s*\)|::view-transition-(group|image-pair|old|new)\(\s*-?[a-zA-Z_][\w-]*\s*\)|::picker\(\s*select\s*\)|::scroll-button\(\s*[\w*-]+\s*\))$/i;

  const elementComputed = global.getComputedStyle;

  defProp(global, 'getComputedStyle', {
    value: function getComputedStyle(el, pseudo) {
      if (pseudo != null && arguments.length > 1) {
        const p = String(pseudo);
        if (p[0] === ':' && !PSEUDO_OK.test(p)) {
          if (!el || !(el instanceof global.Element)) {
            throw lh.bindingError(
              TypeError,
              "Failed to execute 'getComputedStyle' on 'Window': ",
              "parameter 1 is not of type 'Element'."
            );
          }

          return lh.styleObject(new ComputedStyle(null));
        }
      }

      // a removed frame's window computes nothing
      if (lh.detached) return lh.styleObject(new ComputedStyle(null));

      return elementComputed.apply(this, arguments);
    },
    writable: true,
    configurable: true,
    enumerable: true
  });

  const INHERITED = new Set((
    'border-collapse border-spacing caption-side caret-color clip-rule color color-interpolation color-interpolation-filters ' +
    'color-rendering color-scheme cursor direction dominant-baseline empty-cells fill fill-opacity fill-rule font-family font-feature-settings ' +
    'font-kerning font-language-override font-optical-sizing font-palette font-size font-size-adjust font-stretch font-style ' +
    'font-synthesis-small-caps font-synthesis-style font-synthesis-weight font-variant-alternates font-variant-caps font-variant-east-asian ' +
    'font-variant-emoji font-variant-ligatures font-variant-numeric font-variant-position font-variation-settings font-weight forced-color-adjust ' +
    'hyphenate-character hyphenate-limit-chars hyphens image-orientation image-rendering letter-spacing line-break line-height list-style-image ' +
    'list-style-position list-style-type marker-end marker-mid marker-start math-depth math-shift math-style orphans overflow-wrap paint-order ' +
    'pointer-events print-color-adjust quotes ruby-align ruby-position shape-rendering speak stroke stroke-dasharray stroke-dashoffset ' +
    'stroke-linecap stroke-linejoin stroke-miterlimit stroke-opacity stroke-width tab-size text-align text-align-last text-anchor ' +
    'text-autospace text-combine-upright text-decoration-skip-ink text-emphasis-color text-emphasis-position text-emphasis-style text-indent ' +
    'text-justify text-orientation text-rendering text-shadow text-size-adjust text-spacing-trim text-transform text-underline-offset ' +
    'text-underline-position text-wrap-mode text-wrap-style visibility white-space-collapse widows word-break word-spacing writing-mode ' +
    '-webkit-border-horizontal-spacing -webkit-border-vertical-spacing -webkit-locale -webkit-rtl-ordering -webkit-tap-highlight-color ' +
    '-webkit-text-combine -webkit-text-fill-color -webkit-text-orientation -webkit-text-security -webkit-text-stroke-color ' +
    '-webkit-text-stroke-width -webkit-user-modify -webkit-writing-mode -webkit-text-decorations-in-effect').split(' '));

  // logical -> physical for horizontal-tb; inline sides follow the direction
  const LOGICAL_SIZES = {
    'inline-size': 'width',
    'block-size': 'height',
    'min-inline-size': 'min-width',
    'min-block-size': 'min-height',
    'max-inline-size': 'max-width',
    'max-block-size': 'max-height',
    'contain-intrinsic-inline-size': 'contain-intrinsic-width',
    'contain-intrinsic-block-size': 'contain-intrinsic-height',
    'overscroll-behavior-inline': 'overscroll-behavior-x',
    'overscroll-behavior-block': 'overscroll-behavior-y'
  };

  function physicalOf(cs, name) {
    const size = LOGICAL_SIZES[name];
    if (size) return [size];

    const rtl = () => cs.getPropertyValue('direction') === 'rtl';
    const r = /^border-(start|end)-(start|end)-radius$/.exec(name);

    if (r) {
      const v = r[1] === 'start' ? 'top' : 'bottom';
      const h = (r[2] === 'start') !== rtl() ? 'left' : 'right';
      return ['border-' + v + '-' + h + '-radius'];
    }

    const m = /^(margin|padding|inset|border|scroll-margin|scroll-padding)-(block|inline)(?:-(start|end))?(?:-(width|style|color))?$/.exec(name);
    if (!m) return null;

    const sides = m[2] === 'block' ? ['top', 'bottom'] : (rtl() ? ['right', 'left'] : ['left', 'right']);
    const pick = m[3] === 'start' ? [sides[0]] : m[3] === 'end' ? [sides[1]] : sides;
    const suffix = m[4] ? '-' + m[4] : '';

    return pick.map(s => (m[1] === 'inset' ? s : m[1] + '-' + s + suffix));
  }

  const COMPUTED_SHORTHANDS = {
    flex: ['flex-grow', 'flex-shrink', 'flex-basis'],
    gap: ['row-gap', 'column-gap'],
    'place-content': ['align-content', 'justify-content'],
    'place-items': ['align-items', 'justify-items'],
    'place-self': ['align-self', 'justify-self'],
    'flex-flow': ['flex-direction', 'flex-wrap'],
    'overscroll-behavior': ['overscroll-behavior-x', 'overscroll-behavior-y'],
    'text-emphasis': ['text-emphasis-style', 'text-emphasis-color'],
    'scroll-margin': ['scroll-margin-top', 'scroll-margin-right', 'scroll-margin-bottom', 'scroll-margin-left'],
    'scroll-padding': ['scroll-padding-top', 'scroll-padding-right', 'scroll-padding-bottom', 'scroll-padding-left'],
  };

  lh.computedInitial = (cs, name) => {
    const v = COMPUTED_INITIAL[computedIndex.get(name)];

    // a shorthand that all: initial reset: its longhands say what it is
    if (v === undefined) return lh.computedShorthand(cs, name) || '';

    return v === 'currentcolor' ? cs.getPropertyValue('color') : v;
  };

  const PAIR_SHORTHANDS = new Set(['gap', 'place-content', 'place-items', 'place-self', 'overscroll-behavior']);

  function computedFallback(cs, name, depth) {
    const phys = physicalOf(cs, name);
    if (phys) {
      const vals = phys.map(p => cs.getPropertyValue(p));
      return vals.length === 2 && vals[0] === vals[1] ? vals[0] : vals.join(' ');
    }

    const sh = COMPUTED_SHORTHANDS[name];
    if (sh) {
      const vals = sh.map(p => cs.getPropertyValue(p));

      if (PAIR_SHORTHANDS.has(name)) return vals[0] === vals[1] ? vals[0] : vals.join(' ');

      if (sh.length === 4) {
        const [t, r, b, l] = vals;

        return l !== r ? vals.join(' ')
          : b !== t ? t + ' ' + r + ' ' + b
            : r !== t ? t + ' ' + r
              : t;
      }

      return vals.join(' ');
    }

    const i = computedIndex.get(name);
    if (i === undefined) return '';

    // currentcolor inherits as a keyword, so it resolves to the element's color
    if (COMPUTED_INITIAL[i] === 'currentcolor') return cs.getPropertyValue('color');

    const el = cs._el;

    if (INHERITED.has(name) && depth < 64) {
      const p = el.parentElement;

      if (p && !cs._pseudo) {
        const ps = global.getComputedStyle(p);
        const v = ComputedStyle.prototype.getPropertyValue.call(ps, name, depth + 1);
        if (v) return v;
      } else if (cs._pseudo) {
        const v = global.getComputedStyle(el).getPropertyValue(name);
        if (v) return v;
      }
    }

    return COMPUTED_INITIAL[i];
  }

  const computedValue = ComputedStyle.prototype.getPropertyValue;
  const MIN_SIZES = new Set(['min-width', 'min-height', 'min-inline-size', 'min-block-size']);

  // min-* auto stays auto with any aspect-ratio, a degenerate 0/1 too (the engine keeps that one as auto), unless the
  // element has no box
  function keepsMinAuto(cs) {
    const ar = computedValue.call(cs, 'aspect-ratio') || computedFallback(cs, 'aspect-ratio', 0);
    if (!ar || ar === 'auto') return false;

    for (let e = cs._el; e && lh.nodeType(e) === 1; e = lh.parent(e)) {
      if (lh.computedStyle(e, 'display') === 'none') return false;
    }

    return true;
  }

  // a comma list of computed values, commas inside functions kept
  function commaItems(text) {
    const out = [];
    let depth = 0;
    let cur = '';

    for (const ch of text) {
      if (ch === '(') depth++;
      else if (ch === ')') depth--;

      if (ch === ',' && depth === 0) {
        out.push(cur.trim());
        cur = '';
      } else cur += ch;
    }

    out.push(cur.trim());
    return out;
  }

  lh.commaItems = commaItems;

  // Chrome's computed animation is the shortest form: each part only if it is not the initial value (the duration also
  // when a delay follows it), and an item with nothing left is "none"
  const ANIMATION_PARTS = [
    ['duration', '0s'],
    ['timing-function', 'ease'],
    ['delay', '0s'],
    ['iteration-count', '1'],
    ['direction', 'normal'],
    ['fill-mode', 'none'],
    ['play-state', 'running'],
    ['name', 'none']
  ];

  function shortAnimation(v) {
    const parts = [];

    ANIMATION_PARTS.forEach(([p, initial], k) => {
      const initialHere = v[k] === initial || v[k] === '' || (p === 'duration' && v[k] === 'auto');

      if (!initialHere || (p === 'duration' && v[2] !== '0s' && v[2] !== '')) {
        parts.push(p === 'duration' && v[k] === 'auto' ? '0s' : v[k]);
      }
    });

    return parts.length ? parts.join(' ') : 'none';
  }

  function computedAnimation(cs) {
    const lists = ANIMATION_PARTS.map(([p]) => commaItems(computedValue.call(cs, 'animation-' + p) || ''));

    const items = [];

    for (let i = 0; i < lists[7].length; i++)
      items.push(shortAnimation(lists.map((l) => l[i % l.length] || '')));

    return items.join(', ');
  }

  // the second argument is the inheritance depth, used only by computedFallback
  defValue(ComputedStyle.prototype, 'getPropertyValue', function getPropertyValue(name) {
    if ((name === 'animation' || name === '-webkit-animation') && this._el && lh.connected(this._el)) return computedAnimation(this);

    const v = computedValue.call(this, name);
    if (v === '0px' && this._el && !this._pseudo && MIN_SIZES.has(name) && lh.connected(this._el) && keepsMinAuto(this)) return 'auto';

    if (v !== '' || !this._el || !lh.connected(this._el)) return v;

    name = String(name).trim();

    // an empty font-variant is one the shorthand can't hold
    if (name.startsWith('--') || name === 'font-variant') return v;

    return computedFallback(this, name.toLowerCase(), arguments[1] | 0);
  });

  // Chrome's style objects are exotic: every CSS property is an own data property ({ value, writable, enumerable,
  // configurable }), its dashed and Webkit names too, the indexes are own read-only ones, Object.keys lists the indexes,
  // then expandos, then the 741 names (the 9 epub* ones are listed but have no property), and
  // CSSStyleDeclaration.prototype has none of them. A Proxy gives ours that shape; the engine's own methods run on the
  // target, as Chrome's named properties never call a page's replacement of getPropertyValue.
  const styleOwn = new Map();

  for (const c of STYLE_PROPS) {
    if (c === 'cssFloat' || c.startsWith('epub')) continue;

    const d = dashOf(c);
    styleOwn.set(c, d);
    styleOwn.set(d, d);
    if (c.startsWith('webkit')) styleOwn.set('W' + c.slice(1), d);
  }

  const styleApply = Reflect.apply;
  const styleOwnKeys = Reflect.ownKeys;
  const styleGetOwn = Reflect.getOwnPropertyDescriptor;

  const lengthOf = (proto) => Object.getOwnPropertyDescriptor(proto, 'length').get;

  // the methods run with the Proxy as this: the engine's code reads longhands as properties (computed shorthands)
  const styleProxies = new WeakMap();

  // onTarget: the inline style's reads run on the target too. Its getPropertyValue reads its own fields and no property
  // by a CSS name, and through the Proxy each field read was one more trap call (style.opacity took 33x Chrome's time).
  function styleTraps(proto, onTarget) {
    const get = proto.getPropertyValue;
    const set = proto.setProperty;
    const item = proto.item;
    const length = lengthOf(proto);
    const value = lh.styleValue;
    const write = lh.styleSet;

    const len = (t) => styleApply(length, styleProxies.get(t) || t, []);
    const indexOf = (k) => (typeof k === 'string' && isIndexKey(k) ? +k : -1);

    return {
      get(t, k, r) {
        const d = typeof k === 'string' ? styleOwn.get(k) : undefined;
        if (d !== undefined) return onTarget ? value(t, d) : styleApply(get, styleProxies.get(t) || t, [d]);

        const i = indexOf(k);
        if (i >= 0) return i < len(t) ? styleApply(item, styleProxies.get(t) || t, [i]) : undefined;

        // the engine's fields live under a private symbol, which a Proxy doesn't pass on: read them on the target
        return Reflect.get(t, k, typeof k === 'string' && k[0] === '_' ? t : r);
      },

      set(t, k, v, r) {
        const d = typeof k === 'string' ? styleOwn.get(k) : undefined;

        // a write runs on the target: setProperty reads no property by its CSS name, and each of its own fields read
        // through the Proxy was a trap call (Leaflet writes two per marker per zoom step)
        if (d !== undefined) {
          if (onTarget) write(t, d, v == null ? '' : v);
          else styleApply(set, t, [d, v == null ? '' : v]);
          return true;
        }

        if (indexOf(k) >= 0) return true;

        return Reflect.set(t, k, v, typeof k === 'string' && k[0] === '_' ? t : r);
      },

      has(t, k) {
        if (typeof k === 'string' && styleOwn.has(k)) return true;

        const i = indexOf(k);
        if (i >= 0) return i < len(t);

        return Reflect.has(t, k);
      },

      getOwnPropertyDescriptor(t, k) {
        const d = typeof k === 'string' ? styleOwn.get(k) : undefined;

        if (d !== undefined) {
          return { value: styleApply(get, styleProxies.get(t) || t, [d]), writable: true, enumerable: true, configurable: true };
        }

        const i = indexOf(k);
        if (i >= 0) {
          return i < len(t)
            ? { value: styleApply(item, styleProxies.get(t) || t, [i]), writable: false, enumerable: true, configurable: true }
            : undefined;
        }

        const own = styleGetOwn(t, k);

        // the engine's fields aren't the page's
        if (own && typeof k === 'string' && k[0] === '_' && own.configurable) return undefined;

        return own;
      },

      defineProperty(t, k, desc) {
        const d = typeof k === 'string' ? styleOwn.get(k) : undefined;
        if (d !== undefined) {
          if ('value' in desc) styleApply(set, styleProxies.get(t) || t, [d, desc.value == null ? '' : desc.value]);
          return true;
        }

        if (indexOf(k) >= 0) return true;

        return Reflect.defineProperty(t, k, desc);
      },

      deleteProperty(t, k) {
        if ((typeof k === 'string' && styleOwn.has(k)) || indexOf(k) >= 0) return true;

        return Reflect.deleteProperty(t, k);
      },

      ownKeys(t) {
        const keys = [];
        for (let i = 0, n = len(t); i < n; i++)
          keys.push(String(i));

        for (const k of styleOwnKeys(t)) {
          if (typeof k === 'string' && (isIndexKey(k) || styleOwn.has(k) || k[0] === '_')) {
            const own = styleGetOwn(t, k);
            if (own && own.configurable) continue;
          }

          keys.push(k);
        }

        for (const c of STYLE_PROPS)
          keys.push(c);

        return keys;
      },
    };
  }

  const inlineTraps = styleTraps(CSD.prototype, true);
  const computedTraps = styleTraps(ComputedStyle.prototype, false);

  lh.styleObject = (t) => {
    const computed = t instanceof ComputedStyle;
    const p = new Proxy(t, computed ? computedTraps : inlineTraps);

    styleProxies.set(t, p);

    // the inline style's methods run on the object (01-core.js); a computed style's read longhands through the Proxy
    if (!computed) lh.styleTargets.set(p, t);

    return p;
  };

  // the names live on the objects only (cssFloat stays an accessor of the prototype, as Chrome's)
  for (const c of STYLE_PROPS)
    if (c !== 'cssFloat') delete ComputedStyle.prototype[c];

  for (const k of Object.getOwnPropertyNames(ComputedStyle.prototype))
    if (isIndexKey(k)) delete ComputedStyle.prototype[k];

  // Chrome's CSSStyleDeclaration.prototype: these and the engine's _ names, nothing else
  const styleProtoKeep = new Set(['cssText', 'length', 'parentRule', 'cssFloat', 'getPropertyPriority', 'getPropertyValue', 'item',
    'removeProperty', 'setProperty', 'constructor']);

  for (const k of Object.getOwnPropertyNames(CSD.prototype))
    if (k[0] !== '_' && !styleProtoKeep.has(k)) delete CSD.prototype[k];

  defProp(CSD.prototype, 'length', { enumerable: true });
  Object.setPrototypeOf(CSD.prototype, Object.prototype);

  const isSpace = c => c === 32 || c === 9 || c === 10 || c === 13 || c === 12;

  function skipString(s, i) {
    const q = s[i];

    for (i++; i < s.length; i++) {
      const c = s[i];
      if (c === '\\') {
        i++;
        continue;
      }

      if (c === q || c === '\n') return i + 1;
    }

    return i;
  }

  function stripComments(s) {
    if (s.indexOf('/*') < 0) return s;

    let out = '';
    let start = 0;
    let i = 0;
    const n = s.length;

    while (i < n) {
      const c = s.charCodeAt(i);
      if (c === 34 || c === 39) {
        i = skipString(s, i);
        continue;
      }

      if (c === 92) {
        i += 2;
        continue;
      }

      if (c === 47 && s.charCodeAt(i + 1) === 42) {
        const e = s.indexOf('*/', i + 2);
        out += s.slice(start, i);
        i = e < 0 ? n : e + 2;
        start = i;
        continue;
      }

      i++;
    }

    return out + s.slice(start);
  }

  function scanTo(s, i, end, stops) {
    let depth = 0;

    while (i < end) {
      const c = s[i];
      if (c === '"' || c === "'") {
        i = skipString(s, i);
        continue;
      }

      if (c === '\\') {
        i += 2;
        continue;
      }

      if (depth === 0 && stops.indexOf(c) >= 0) return i;

      if (c === '(' || c === '[' || c === '{') depth++;
      else if ((c === ')' || c === ']' || c === '}') && depth > 0) depth--;

      i++;
    }

    return end;
  }

  function splitTop(s, sep) {
    const out = [];
    let i = 0;

    for (; ;) {
      const k = scanTo(s, i, s.length, sep);
      out.push(s.slice(i, k).trim());

      if (k >= s.length) break;
      i = k + 1;
    }

    return out;
  }

  const collapse = s => s.replace(/\s+/g, ' ').trim();

  const unquote = s => {
    s = s.trim();
    return (s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0] ? s.slice(1, -1) : s;
  };

  const quote = s => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

  const isIdent = s => /^-?([a-zA-Z_]|[^\x00-\x7f]|\\.)([\w-]|[^\x00-\x7f]|\\.)*$/.test(s) || /^--[\w-]*$/.test(s);

  // An+B of :nth-child() and the like, with "of" and what follows it
  const STEPS = /^\s*(even|odd|[+-]?\d+|[+-]?\d*n(\s*[+-]\s*\d+)?)\s*(\sof\s.*)?$/i;

  function badSelector(p) {
    for (const m of p.matchAll(/:nth-(?:last-)?(?:child|of-type)\(([^()]*)/gi))
      if (!STEPS.test(m[1])) return true;

    let depth = 0;
    let last = '';

    for (let i = 0; i < p.length; i++) {
      const c = p[i];
      if (c === '"' || c === "'") {
        i = skipString(p, i) - 1;
        last = 'x';
        continue;
      }

      if (c === '\\') {
        i++;
        last = 'x';
        continue;
      }

      if (c === '(' || c === '[') {
        depth++;
        last = 'x';
        continue;
      }

      if (c === ')' || c === ']') {
        if (--depth < 0) return true;
        last = 'x';
        continue;
      }

      if (depth) continue;

      if (/[<{};@!%`?/]/.test(c)) return true;

      if (c === '>' || c === '+' || c === '~') {
        if (last === 'comb') return true;
        last = 'comb';
        continue;
      }

      if (!isSpace(c.charCodeAt(0))) last = 'x';
    }

    if (depth !== 0 || last === 'comb') return true;

    return /::(part|slotted|highlight|picker|cue-region)(?!\()(?![\w-])/i.test(p);
  }

  function normSelector(text, nested) {
    const parts = splitTop(String(text), ',');

    const out = [];

    for (const p of parts) {
      if (!p || badSelector(p)) return null;

      let s = '';
      let depth = 0;

      for (let i = 0; i < p.length; i++) {
        const c = p[i];
        if (c === '"' || c === "'") {
          const e = skipString(p, i);
          s += p.slice(i, e);
          i = e - 1;
          continue;
        }

        if (c === '\\') {
          s += p.slice(i, i + 2);
          i++;
          continue;
        }

        if (c === '(' || c === '[') depth++;
        else if ((c === ')' || c === ']') && depth > 0) depth--;

        if (depth === 0 && (c === '>' || c === '+' || c === '~')) {
          s = s.replace(/ $/, '') + (s ? ' ' : '') + c + ' ';
          while (i + 1 < p.length && isSpace(p.charCodeAt(i + 1)))
            i++;
          continue;
        }

        if (isSpace(c.charCodeAt(0))) {
          if (s && !s.endsWith(' ') && !s.endsWith('(')) s += ' ';
          continue;
        }

        if (c === ')' && s.endsWith(' ')) s = s.slice(0, -1);
        s += c;
      }

      s = s.trim().replace(
        /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(^|[^:]):(before|after|first-line|first-letter)(?![\w-])/gi,
        (m, quoted, a, b) => quoted || a + '::' + b.toLowerCase()
      );

      if (!s) return null;

      if (nested && !s.includes('&')) s = '& ' + s;
      out.push(s);
    }

    return out.length ? out.join(', ') : null;
  }

  function normMediaQuery(q) {
    let s = '';
    q = collapse(q);

    for (let i = 0; i < q.length; i++) {
      const c = q[i];

      if (c === '(') {
        const e = scanTo(q, i + 1, q.length, ')');
        const inner = q.slice(i + 1, e).trim();
        const m = /^([a-zA-Z-]+)\s*:\s*([\s\S]*)$/.exec(inner);

        if (m && !inner.includes('(')) s += '(' + m[1].toLowerCase() + ': ' + m[2].trim() + ')';
        else if (inner.startsWith('(') || /^not\s/i.test(inner)) s += '(' + normMediaQuery(inner) + ')';
        else s += '(' + inner + ')';

        i = e;
        continue;
      }

      s += c.toLowerCase();
    }

    return s;
  }

  function normMedia(text) {
    const t = String(text).trim();

    if (!t) return '';

    return splitTop(t, ',').map(normMediaQuery).filter(Boolean).join(', ');
  }

  // rules keep their source in _raw; the engine's sheet re-serializes only rules a script changed

  const STYLE_RULE = 1;
  const CHARSET_RULE = 2;
  const IMPORT_RULE = 3;
  const MEDIA_RULE = 4;
  const FONT_FACE_RULE = 5;
  const PAGE_RULE = 6;
  const KEYFRAMES_RULE = 7;
  const KEYFRAME_RULE = 8;
  const MARGIN_RULE = 9;
  const NAMESPACE_RULE = 10;
  const COUNTER_STYLE_RULE = 11;
  const SUPPORTS_RULE = 12;
  const FONT_FEATURE_VALUES_RULE = 14;

  const RULE_CONSTANTS = {
    STYLE_RULE, CHARSET_RULE, IMPORT_RULE, MEDIA_RULE, FONT_FACE_RULE, PAGE_RULE, KEYFRAMES_RULE, KEYFRAME_RULE,
    MARGIN_RULE, NAMESPACE_RULE, COUNTER_STYLE_RULE, SUPPORTS_RULE, FONT_FEATURE_VALUES_RULE
  };

  function declMap(text) {
    const map = mapOf(parseDecls(text || ''));

    for (const k of [...map.keys()])
      if (!knownProps.has(k) && !k.startsWith('--')) map.delete(k);

    return map;
  }

  class CSSFontFaceDescriptors extends CSD {
    constructor() {
      throw illegal();
    }
  }

  class CSSPositionTryDescriptors extends CSD {
    constructor() {
      throw illegal();
    }
  }

  function ruleStyle(rule, text) {
    const st = Object.create(
      rule instanceof CSSFontFaceRule ? CSSFontFaceDescriptors.prototype
        : rule instanceof CSSPositionTryRule ? CSSPositionTryDescriptors.prototype
          : CSD.prototype
    );

    st._el = null;
    st._rule = rule;
    st._text = undefined;
    st._parsed = declMap(text);

    return lh.styleObject(st);
  }

  class CSSRule {
    constructor(key) {
      if (key !== KEY) throw illegal();

      this._parent = null;
      this._sheet = null;
      this._raw = null;
    }

    get type() { return 0; }
    get cssText() { return this._text(false); }
    set cssText(v) { }
    get parentRule() { return this._parent; }
    get parentStyleSheet() { return this._sheet; }

    _text() {
      return '';
    }

    _changed() {
      for (let r = this; r; r = r._parent)
        r._raw = null;

      if (this._sheet) this._sheet._rulesChanged();
    }

    _styleChanged() {
      this._changed();
    }

    // declarations stay as source text until first read
    get _styleDecl() { return this._style || (this._style = ruleStyle(this, this._decls)); }

    _declText(engine) {
      return engine && !this._style ? collapse(this._decls || '') : serializeDecls(this._styleDecl._parsed, !engine);
    }
  }

  for (const [k, v] of Object.entries(RULE_CONSTANTS)) {
    defProp(CSSRule, k, { value: v, enumerable: true });
    defProp(CSSRule.prototype, k, { value: v, enumerable: true });
  }

  const RL = lh.privateSymbol('rules');

  class CSSRuleList {
    constructor(key, arr) {
      if (key !== KEY) throw illegal();

      defProp(this, RL, { value: { a: arr, n: 0 } });
      syncIndexes(this, this[RL]);
    }

    get length() { return this[RL].a.length; }

    item(i) {
      const r = this[RL].a[Number(i) >>> 0];
      return r === undefined ? null : r;
    }

    [Symbol.iterator]() {
      return this[RL].a.slice()[Symbol.iterator]();
    }
  }

  function syncIndexes(target, st, from) {
    const a = st.a;

    for (let i = from || 0; i < a.length; i++)
      defProp(target, i, { value: a[i], enumerable: true, configurable: true });

    for (let i = a.length; i < st.n; i++)
      delete target[i];

    st.n = a.length;
  }

  function listOf(owner) {
    if (!owner._kids) owner._kids = [];

    if (!owner._list) owner._list = new CSSRuleList(KEY, owner._kids);

    return owner._list;
  }

  function relist(owner, from) {
    if (owner._list) {
      owner._list[RL].a = owner._kids;
      syncIndexes(owner._list, owner._list[RL], from);
    }
  }

  function adopt(rule, parent, sheet) {
    rule._parent = parent;
    setSheet(rule, sheet);
  }

  function setSheet(rule, sheet) {
    rule._sheet = sheet;

    if (rule._kids) {
      for (const k of rule._kids)
        setSheet(k, sheet);
    }
  }

  function blockText(rule, engine) {
    let s = '';

    if (rule._kids) {
      for (const k of rule._kids)
        s += '  ' + k._text(engine) + '\n';
    }

    return s;
  }

  function nestedIn(rule) {
    for (let r = rule; r; r = r._parent)
      if (r instanceof CSSStyleRule) return true;

    return false;
  }

  function insertInto(owner, iface, text, index, nested, top) {
    text = String(text);
    index = index === undefined ? 0 : Number(index) >>> 0;

    const kids = owner._kids || (owner._kids = []);

    if (index > kids.length) {
      throw new DOMException(
        `Failed to execute 'insertRule' on '${iface}': The index provided (${index}) is larger than the maximum index (${kids.length}).`,
        'IndexSizeError'
      );
    }

    const parsed = parseRules(
      stripComments(text),
      top ? null : owner,
      owner instanceof CSSStyleSheet ? owner : owner._sheet,
      nested,
      'insert'
    );

    if (parsed.length !== 1) {
      throw new DOMException(`Failed to execute 'insertRule' on '${iface}': Failed to parse the rule '${text}'.`, 'SyntaxError');
    }

    const rule = parsed[0];

    if (!top && (rule instanceof CSSImportRule || rule instanceof CSSNamespaceRule)) {
      throw new DOMException(
        `Failed to execute 'insertRule' on '${iface}': '${rule.type === IMPORT_RULE ? '@import' : '@namespace'}' rules cannot be inserted inside a group rule.`,
        'HierarchyRequestError'
      );
    }

    if (
      top &&
      rule instanceof CSSImportRule &&
      kids.slice(0, index).some(r => !(r instanceof CSSImportRule) && !(r instanceof CSSLayerStatementRule))
    ) {
      throw new DOMException(`Failed to execute 'insertRule' on '${iface}': Failed to insert the rule.`, 'HierarchyRequestError');
    }

    if (
      top &&
      !(rule instanceof CSSImportRule) &&
      !(rule instanceof CSSLayerStatementRule) &&
      !(rule instanceof CSSNamespaceRule) &&
      kids.slice(index).some(r => r instanceof CSSImportRule)
    ) {
      throw new DOMException(`Failed to execute 'insertRule' on '${iface}': Failed to insert the rule.`, 'HierarchyRequestError');
    }

    kids.splice(index, 0, rule);
    adopt(rule, top ? null : owner, top ? owner : owner._sheet);
    relist(owner, index);

    return index;
  }

  function deleteFrom(owner, iface, index) {
    index = Number(index) >>> 0;

    const kids = owner._kids || [];

    if (index >= kids.length) {
      throw new DOMException(
        `Failed to execute 'deleteRule' on '${iface}': The index provided (${index}) is larger than the maximum index (${kids.length - 1}).`,
        'IndexSizeError'
      );
    }

    const [rule] = kids.splice(index, 1);
    adopt(rule, null, null);
    relist(owner, index);
  }

  class CSSStyleRule extends CSSRule {
    get type() { return STYLE_RULE; }
    get selectorText() { return this._sel; }

    set selectorText(v) {
      const s = normSelector(stripComments(String(v)), nestedIn(this._parent));

      if (s === null || s === this._sel) return;

      this._sel = s;
      this._changed();
    }

    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }
    get styleMap() { return this._smap || (this._smap = new StylePropertyMap(KEY, declSource(this._styleDecl))); }
    get cssRules() { return listOf(this); }

    insertRule(rule, index = undefined) {
      const i = insertInto(this, 'CSSStyleRule', rule, index, true, false);
      this._changed();
      return i;
    }

    deleteRule(index) {
      deleteFrom(this, 'CSSStyleRule', index);
      this._changed();
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const decls = this._declText(engine);

      if (!this._kids || !this._kids.length) return this._sel + (decls ? ' { ' + decls + ' }' : ' { }');

      return this._sel + ' {\n' + (decls ? '  ' + decls + '\n' : '') + blockText(this, engine) + '}';
    }
  }

  class CSSGroupingRule extends CSSRule {
    constructor(key) {
      super(key);

      if (new.target === CSSGroupingRule) throw illegal();
    }

    get cssRules() { return listOf(this); }

    insertRule(rule, index = undefined) {
      const i = insertInto(this, this.constructor.name, rule, index, nestedIn(this), false);
      this._changed();
      return i;
    }

    deleteRule(index) {
      deleteFrom(this, this.constructor.name, index);
      this._changed();
    }

    _head() {
      return '';
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      return this._head() + ' {\n' + blockText(this, engine) + '}';
    }
  }

  class CSSConditionRule extends CSSGroupingRule {
    constructor(key) {
      super(key);

      if (new.target === CSSConditionRule) throw illegal();
    }

    get conditionText() { return this._cond; }
  }

  class CSSMediaRule extends CSSConditionRule {
    get type() { return MEDIA_RULE; }

    get media() {
      return this._media || (this._media = new MediaList(KEY, () => this._cond, (v) => {
        this._cond = normMedia(v);
        this._changed();
      }));
    }

    set media(v) { this.media.mediaText = v; }

    _head() {
      return '@media ' + this._cond;
    }
  }

  class CSSSupportsRule extends CSSConditionRule {
    get type() { return SUPPORTS_RULE; }

    _head() {
      return '@supports ' + this._cond;
    }
  }

  class CSSContainerRule extends CSSConditionRule {
    get containerName() { return this._name; }
    get containerQuery() { return this._query; }
    get conditions() { return [{ name: this._name, query: this._query }]; }
    get conditionText() { return this._name ? this._name + (this._query ? ' ' + this._query : '') : this._query; }

    _head() {
      return '@container ' + this.conditionText;
    }
  }

  class CSSLayerBlockRule extends CSSGroupingRule {
    get name() { return this._name; }

    _head() {
      return this._name ? '@layer ' + this._name : '@layer';
    }
  }

  class CSSScopeRule extends CSSGroupingRule {
    get start() { return this._start; }
    get end() { return this._end; }

    _head() {
      return '@scope' +
        (this._start !== null ? ' (' + this._start + ')' : '') +
        (this._end !== null ? ' to (' + this._end + ')' : '');
    }
  }

  class CSSStartingStyleRule extends CSSGroupingRule {
    _head() {
      return '@starting-style';
    }
  }

  class CSSPageRule extends CSSGroupingRule {
    get type() { return PAGE_RULE; }
    get selectorText() { return this._sel; }

    set selectorText(v) {
      this._sel = collapse(String(v));
      this._changed();
    }

    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const parts = [];
      const decls = this._declText(engine);

      if (decls) parts.push(decls);
      if (this._kids) {
        for (const k of this._kids)
          parts.push(k._text(engine));
      }

      return '@page' + (this._sel ? ' ' + this._sel : '') + ' { ' + parts.join(' ') + (parts.length ? ' }' : '}');
    }
  }

  class CSSMarginRule extends CSSRule {
    get type() { return MARGIN_RULE; }
    get name() { return this._name; }
    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const decls = this._declText(engine);

      return '@' + this._name + ' { ' + (decls ? decls + ' ' : '') + '}';
    }
  }

  class CSSNestedDeclarations extends CSSRule {
    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      return engine && this._raw !== null ? this._raw : this._declText(engine);
    }
  }

  function descriptorText(rule, head, engine) {
    if (engine && rule._raw !== null) return rule._raw;

    const decls = rule._declText(engine);

    return head + ' { ' + (decls ? decls + ' ' : '') + '}';
  }

  class CSSFontFaceRule extends CSSRule {
    get type() { return FONT_FACE_RULE; }
    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      return descriptorText(this, '@font-face', engine);
    }
  }

  class CSSPositionTryRule extends CSSRule {
    get name() { return this._name; }
    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      return descriptorText(this, '@position-try ' + this._name, engine);
    }
  }

  const descriptor = (rule, name) => rule._styleDecl.getPropertyValue(name);

  class CSSPropertyRule extends CSSRule {
    get name() { return this._name; }
    get syntax() { return unquote(descriptor(this, 'syntax')); }
    get inherits() { return descriptor(this, 'inherits').trim().toLowerCase() === 'true'; }

    get initialValue() {
      const v = descriptor(this, 'initial-value');
      return v === '' ? null : v;
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const parts = [];

      if (descriptor(this, 'syntax') !== '') parts.push('syntax: ' + quote(this.syntax) + ';');
      if (descriptor(this, 'inherits') !== '') parts.push('inherits: ' + this.inherits + ';');
      if (this.initialValue !== null) parts.push('initial-value: ' + this.initialValue + ';');

      return '@property ' + this._name + ' { ' + (parts.length ? parts.join(' ') + ' ' : '') + '}';
    }
  }

  class CSSCounterStyleRule extends CSSRule {
    get type() { return COUNTER_STYLE_RULE; }
    get name() { return this._name; }

    set name(v) {
      v = String(v).trim();

      if (isIdent(v) && !/^(none|decimal|disc|square|circle|disclosure-open|disclosure-closed)$/i.test(v)) {
        this._name = v;
        this._changed();
      }
    }

    _text(engine) {
      return descriptorText(this, '@counter-style ' + this._name, engine);
    }
  }

  for (const [prop, name] of [
    ['system', 'system'],
    ['symbols', 'symbols'],
    ['additiveSymbols', 'additive-symbols'],
    ['negative', 'negative'],
    ['prefix', 'prefix'],
    ['suffix', 'suffix'],
    ['range', 'range'],
    ['pad', 'pad'],
    ['speakAs', 'speak-as'],
    ['fallback', 'fallback']
  ]) {
    defGetter(CSSCounterStyleRule.prototype, prop, function () {
      return descriptor(this, name);
    }, function (v) {
      this._styleDecl.setProperty(name, String(v));
    });
  }

  class CSSFontPaletteValuesRule extends CSSRule {
    get name() { return this._name; }
    get fontFamily() { return descriptor(this, 'font-family'); }
    get basePalette() { return descriptor(this, 'base-palette'); }
    get overrideColors() { return descriptor(this, 'override-colors'); }

    _text(engine) {
      return descriptorText(this, '@font-palette-values ' + this._name, engine);
    }
  }

  class CSSViewTransitionRule extends CSSRule {
    get navigation() { return descriptor(this, 'navigation'); }

    get types() {
      const t = descriptor(this, 'types').trim();

      return Object.freeze(t && t !== 'none' ? t.split(/\s+/) : []);
    }

    _text(engine) {
      return descriptorText(this, '@view-transition', engine);
    }
  }

  class CSSFontFeatureValuesRule extends CSSRule {
    get type() { return FONT_FEATURE_VALUES_RULE; }
    get fontFamily() { return this._family; }

    set fontFamily(v) {
      this._family = familyList(String(v));
      this._changed();
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const blocks = this._blocks.map(b => '@' + b.name + ' { ' +
        b.decls.map(([k, v]) => k + ': ' + v + ';').join(' ') +
        (b.decls.length ? ' }' : '}'));

      return '@font-feature-values ' + this._family + ' { ' + (blocks.length ? blocks.join(' ') + ' ' : '') + '}';
    }
  }

  for (const name of ['annotation', 'characterVariant', 'ornaments', 'styleset', 'stylistic', 'swash']) {
    const at = name === 'characterVariant' ? 'character-variant' : name;

    defGetter(CSSFontFeatureValuesRule.prototype, name, function () {
      const m = new Map();

      for (const b of this._blocks) {
        if (b.name === at) {
          for (const [k, v] of b.decls)
            m.set(k, v.split(/\s+/).map(Number));
        }
      }

      return m;
    });
  }

  const familyList = t => splitTop(t, ',')
    .map(f => (/^["']/.test(f) || !/\s/.test(f) ? f : quote(collapse(f))))
    .join(', ');

  class CSSImportRule extends CSSRule {
    get type() { return IMPORT_RULE; }
    get href() { return this._href; }

    get media() {
      return this._media || (this._media = new MediaList(KEY, () => this._mediaText, (v) => {
        this._mediaText = normMedia(v);
        this._changed();
      }));
    }

    set media(v) { this.media.mediaText = v; }
    get layerName() { return this._layer; }
    get supportsText() { return this._supports; }

    get styleSheet() {
      if (!this._styleSheet) {
        const s = new CSSStyleSheet();
        lh.ro(s, 'parentStyleSheet').parentStyleSheet = this._sheet;
        s._ownerRule = this;

        try {
          s._href = new URL(this._href, document.baseURI).href;
        } catch (e) {
          s._href = this._href;
        }

        this._styleSheet = s;
      }

      return this._styleSheet;
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      return '@import url(' + quote(this._href) + ')' +
        (this._layer === null ? '' : this._layer ? ' layer(' + this._layer + ')' : ' layer') +
        (this._supports === null ? '' : ' supports(' + this._supports + ')') +
        (this._mediaText ? ' ' + this._mediaText : '') + ';';
    }
  }

  class CSSNamespaceRule extends CSSRule {
    get type() { return NAMESPACE_RULE; }
    get namespaceURI() { return this._uri; }
    get prefix() { return this._prefix; }

    _text(engine) {
      return engine && this._raw !== null
        ? this._raw
        : '@namespace ' + (this._prefix ? this._prefix + ' ' : '') + 'url(' + quote(this._uri) + ');';
    }
  }

  class CSSLayerStatementRule extends CSSRule {
    get nameList() { return Object.freeze(this._names.slice()); }

    _text(engine) {
      return engine && this._raw !== null ? this._raw : '@layer ' + this._names.join(', ') + ';';
    }
  }

  const KF = lh.privateSymbol('keyframes');

  function keyText(t) {
    const keys = String(t).split(',').map(k => k.trim().toLowerCase());

    const out = [];

    for (const k of keys) {
      if (k === 'from') out.push('0%');
      else if (k === 'to') out.push('100%');
      else if (/^[+]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?%$/.test(k) && parseFloat(k) <= 100) out.push(String(parseFloat(k)) + '%');
      else return null;
    }

    return out.length ? out.join(', ') : null;
  }

  class CSSKeyframesRule extends CSSRule {
    get type() { return KEYFRAMES_RULE; }
    get name() { return this._name; }

    set name(v) {
      this._name = String(v);
      this._changed();
    }

    get cssRules() { return listOf(this); }
    get length() { return (this._kids || []).length; }

    appendRule(text) {
      const r = parseKeyframe(stripComments(String(text)));

      if (!r) {
        throw new DOMException(
          `Failed to execute 'appendRule' on 'CSSKeyframesRule': Failed to parse the rule '${text}'.`,
          'SyntaxError'
        );
      }

      (this._kids || (this._kids = [])).push(r);
      adopt(r, this, this._sheet);

      this._sync();
      this._changed();
    }

    deleteRule(key) {
      const i = this._find(key);
      if (i < 0) return;

      const [r] = this._kids.splice(i, 1);
      adopt(r, null, null);

      this._sync();
      this._changed();
    }

    findRule(key) {
      const i = this._find(key);
      return i < 0 ? null : this._kids[i];
    }

    _find(key) {
      const k = keyText(key);
      const kids = this._kids || [];

      if (k !== null) {
        for (let i = kids.length - 1; i >= 0; i--)
          if (kids[i]._key === k) return i;
      }

      return -1;
    }

    _sync() {
      relist(this, 0);

      if (!this[KF]) defProp(this, KF, { value: { a: null, n: 0 } });

      this[KF].a = this._kids || [];
      syncIndexes(this, this[KF]);
    }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const name = isIdent(this._name) ? this._name : quote(this._name);

      return '@keyframes ' + name + ' { \n' + blockText(this, engine) + '}';
    }
  }

  class CSSKeyframeRule extends CSSRule {
    get type() { return KEYFRAME_RULE; }
    get keyText() { return this._key; }

    set keyText(v) {
      const k = keyText(v);

      if (k === null) {
        throw new DOMException(
          `Failed to set the 'keyText' property on 'CSSKeyframeRule': The key '${v}' is invalid and cannot be parsed`,
          'SyntaxError'
        );
      }

      this._key = k;
      this._changed();
    }

    get style() { return this._styleDecl; }
    set style(v) { this._styleDecl.cssText = v; }

    _text(engine) {
      if (engine && this._raw !== null) return this._raw;

      const decls = this._declText(engine);

      return this._key + ' { ' + (decls ? decls + ' ' : '') + '}';
    }
  }

  function parseKeyframe(text) {
    const t = text.trim();

    const k = scanTo(t, 0, t.length, '{');
    if (k >= t.length) return null;

    const e = scanTo(t, k + 1, t.length, '}');
    if (t.slice(e + 1).trim()) return null;

    const key = keyText(t.slice(0, k));
    if (key === null) return null;

    const r = new CSSKeyframeRule(KEY);
    r._key = key;
    r._decls = t.slice(k + 1, e);
    r._raw = t;

    return r;
  }

  const MARGIN_NAMES = new Set(['top-left-corner', 'top-left', 'top-center', 'top-right', 'top-right-corner', 'bottom-left-corner',
    'bottom-left', 'bottom-center', 'bottom-right', 'bottom-right-corner', 'left-top', 'left-middle', 'left-bottom', 'right-top',
    'right-middle', 'right-bottom']);

  // kind: 'sheet', 'insert', 'keyframes', 'page'; declarations before the first rule go to lead
  function parseRules(s, parent, sheet, nested, kind, lead) {
    const out = [];
    const end = s.length;
    let i = 0;
    let seenOther = false;
    let pending = null;

    const flushDecls = () => {
      if (pending === null) return;

      if (lead && !out.length) lead.text += pending;
      else if (pending.trim()) {
        const r = new CSSNestedDeclarations(KEY);
        r._decls = pending;
        r._raw = collapse(pending);
        r._parent = parent;
        r._sheet = sheet;
        if (declMap(pending).size) out.push(r);
      }

      pending = null;
    };

    while (i < end) {
      while (i < end && isSpace(s.charCodeAt(i)))
        i++;

      if (i >= end) break;

      const c = s[i];
      if (c === ';' || c === '}') {
        i++;
        continue;
      }

      const start = i;

      if (c === '@') {
        let j = i + 1;
        while (j < end && /[\w-]/.test(s[j]))
          j++;

        const name = s.slice(i + 1, j).toLowerCase();
        const k = scanTo(s, j, end, ';{}');
        const prelude = s.slice(j, k).trim();

        let rule;
        if (k >= end || s[k] !== '{') {
          i = k + 1;

          rule = statementRule(name, prelude, kind, seenOther);
          if (rule) rule._raw = s.slice(start, Math.min(k + 1, end)).trim();
        } else {
          const e = scanTo(s, k + 1, end, '}');
          i = e + 1;

          rule = blockRule(name, prelude, s.slice(k + 1, e), parent, sheet, nested, kind);
          if (rule) rule._raw = s.slice(start, Math.min(e + 1, end));
        }

        if (rule) {
          flushDecls();

          if (
            !(rule instanceof CSSImportRule) &&
            !(rule instanceof CSSLayerStatementRule) &&
            !(rule instanceof CSSNamespaceRule)
          ) seenOther = true;

          rule._parent = parent;
          rule._sheet = sheet;
          out.push(rule);
        }

        continue;
      }

      if (nested && kind !== 'keyframes') {
        const k = scanTo(s, i, end, ';{}');
        const head = s.slice(i, k);

        if (s[k] !== '{' || /^\s*--[\w-]*\s*:/.test(head)) {
          const e = s[k] === '{' ? scanTo(s, k, end, ';}') : k;

          if (pending === null) pending = '';
          pending += s.slice(i, e) + ';';
          i = e + 1;
          continue;
        }
      }

      const k = scanTo(s, i, end, '{');
      if (k >= end) break;

      const e = scanTo(s, k + 1, end, '}');
      const prelude = s.slice(i, k).trim();
      const body = s.slice(k + 1, e);
      i = e + 1;

      let rule = null;

      if (kind === 'keyframes') {
        const key = keyText(prelude);
        if (key !== null) {
          rule = new CSSKeyframeRule(KEY);
          rule._key = key;
          rule._decls = body;
        }
      } else if (kind !== 'page') {
        const sel = normSelector(prelude, nested);
        if (sel !== null) rule = styleRule(sel, body, sheet);
      }

      if (rule) {
        flushDecls();
        seenOther = true;

        rule._raw = s.slice(start, Math.min(e + 1, end));
        rule._parent = parent;
        rule._sheet = sheet;

        if (rule._kids) {
          for (const kid of rule._kids)
            kid._parent = rule;
        }

        out.push(rule);
      }
    }

    flushDecls();

    return out;
  }

  function styleRule(sel, body, sheet) {
    const r = new CSSStyleRule(KEY);
    r._sel = sel;

    if (body.indexOf('{') < 0) {
      r._decls = body;
      return r;
    }

    const lead = { text: '' };
    r._kids = parseRules(body, r, sheet, true, 'nested', lead);
    r._decls = lead.text;

    return r;
  }

  function statementRule(name, prelude, kind, seenOther) {
    if (name === 'import' && (kind === 'sheet' || kind === 'insert') && !seenOther) {
      const r = new CSSImportRule(KEY);
      let rest = prelude;

      let m = /^url\(\s*("([^"]*)"|'([^']*)'|[^)]*)\s*\)/i.exec(rest);

      if (m) {
        r._href = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[1].trim();
        rest = rest.slice(m[0].length);
      } else if ((m = /^("([^"]*)"|'([^']*)')/.exec(rest))) {
        r._href = m[2] !== undefined ? m[2] : m[3];
        rest = rest.slice(m[0].length);
      } else return null;

      rest = rest.trim();

      r._layer = null;
      r._supports = null;

      if ((m = /^layer\b(\(([^)]*)\))?/i.exec(rest))) {
        r._layer = m[2] !== undefined ? collapse(m[2]) : '';
        rest = rest.slice(m[0].length).trim();
      }

      if (/^supports\(/i.test(rest)) {
        const e = scanTo(rest, 9, rest.length, ')');
        const cond = rest.slice(9, e).trim();

        r._supports = collapse(cond);
        rest = rest.slice(e + 1).trim();
      }

      r._mediaText = normMedia(rest);
      return r;
    }

    if (name === 'namespace' && (kind === 'sheet' || kind === 'insert')) {
      const m = /^(?:([\w-]+)\s+)?(?:url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)|"([^"]*)"|'([^']*)')$/i.exec(prelude);

      if (!m) return null;

      const r = new CSSNamespaceRule(KEY);
      r._prefix = m[1] || '';
      r._uri = [m[2], m[3], m[4], m[5], m[6]].find(x => x !== undefined) || '';

      return r;
    }

    if (name === 'layer' && kind !== 'keyframes' && kind !== 'page') {
      const names = splitTop(prelude, ',').map(collapse);

      if (!names.length || names.some(n => !n || !layerName(n))) return null;

      const r = new CSSLayerStatementRule(KEY);
      r._names = names;
      return r;
    }

    return null;
  }

  function blockRule(name, prelude, body, parent, sheet, nested, kind) {
    let r;

    const group = (rule) => {
      rule._kids = parseRules(body, rule, sheet, nested, nested ? 'nested' : 'group');
      return rule;
    };

    if (kind === 'page') {
      if (!MARGIN_NAMES.has(name)) return null;

      r = new CSSMarginRule(KEY);
      r._name = name;
      r._decls = body;
      return r;
    }

    if (kind === 'keyframes') return null;

    switch (name) {
      case 'media':
        r = new CSSMediaRule(KEY);
        r._cond = normMedia(prelude);
        return group(r);
      case 'supports':
        if (!prelude) return null;

        r = new CSSSupportsRule(KEY);
        r._cond = collapse(prelude);
        return group(r);
      case 'container': {
        r = new CSSContainerRule(KEY);

        const c = containerPrelude(prelude);
        if (!c) return null;

        r._name = c[0];
        r._query = c[1];
        return group(r);
      }
      case 'layer': {
        const n = collapse(prelude);
        if (n && !layerName(n)) return null;

        r = new CSSLayerBlockRule(KEY);
        r._name = n;
        return group(r);
      }
      case 'scope': {
        r = new CSSScopeRule(KEY);
        const m = /^(?:\(((?:[^()]|\([^()]*\))*)\))?\s*(?:to\s*\(((?:[^()]|\([^()]*\))*)\))?$/i.exec(prelude);

        if (!m) return null;

        r._start = m[1] !== undefined ? scopeSelector(m[1]) : null;
        r._end = m[2] !== undefined ? scopeSelector(m[2]) : null;

        if ((m[1] !== undefined && r._start === null) || (m[2] !== undefined && r._end === null)) return null;

        return group(r);
      }
      case 'starting-style':
        return group(new CSSStartingStyleRule(KEY));
      case 'font-face':
        r = new CSSFontFaceRule(KEY);
        r._decls = body;
        return nested ? null : r;
      case 'keyframes':
      case '-webkit-keyframes': {
        const n = unquote(prelude);
        if (!n || nested) return null;

        r = new CSSKeyframesRule(KEY);
        r._name = n;
        r._kids = parseRules(body, r, sheet, false, 'keyframes');

        r._sync();
        return r;
      }
      case 'property':
        if (!/^--[\w-]+$/.test(prelude) || nested) return null;

        r = new CSSPropertyRule(KEY);
        r._name = prelude;
        r._decls = body;
        return r;
      case 'page': {
        if (nested) return null;

        r = new CSSPageRule(KEY);
        r._sel = collapse(prelude);

        const lead = { text: '' };
        r._kids = parseRules(body, r, sheet, true, 'page', lead);
        r._decls = lead.text;

        return r;
      }
      case 'counter-style':
        if (!isIdent(prelude) || nested) return null;

        r = new CSSCounterStyleRule(KEY);
        r._name = prelude;
        r._decls = body;
        return r;
      case 'font-palette-values':
        if (!/^--[\w-]+$/.test(prelude) || nested) return null;

        r = new CSSFontPaletteValuesRule(KEY);
        r._name = prelude;
        r._decls = body;
        return r;
      case 'view-transition':
        if (nested) return null;

        r = new CSSViewTransitionRule(KEY);
        r._decls = body;
        return r;
      case 'position-try':
        if (!/^--[\w-]+$/.test(prelude) || nested) return null;

        r = new CSSPositionTryRule(KEY);
        r._name = prelude;
        r._decls = body;
        return r;
      case 'font-feature-values': {
        if (!prelude || nested) return null;

        r = new CSSFontFeatureValuesRule(KEY);
        r._family = familyList(prelude);
        r._blocks = [];

        const re = /@([\w-]+)\s*\{([^}]*)\}/g;
        let m;

        while ((m = re.exec(body)))
          r._blocks.push({
            name: m[1].toLowerCase(),
            decls: [...new Map(parseDecls(m[2]).map(d => [d.name, collapse(d.value)]))]
          });

        return r;
      }
    }

    return null;
  }

  const layerName = n => n.split('.').every(
    p => /^(--[\w\u0080-￿-]*|-?[a-zA-Z_\u0080-￿][\w\u0080-￿-]*)$/.test(p) &&
      !/^(initial|inherit|unset|revert|revert-layer|default)$/i.test(p)
  );

  const replaceRefused = (sheet, method) => (sheet.ownerNode || sheet._ownerRule
    ? new DOMException(
      "Failed to execute '" + method + "' on 'CSSStyleSheet': Can't call " + method + ' on non-constructed CSSStyleSheets.',
      'NotAllowedError'
    )
    : null);

  const scopeSelector = (t) => {
    if (!t.trim() || /::|:(before|after|first-line|first-letter)(?![\w-])/i.test(t)) return null;
    return normSelector(t, false);
  };

  // for a list, the first entry's name and query are kept
  const CONTAINER_KEYWORDS = /^(none|and|or|not|default|initial|inherit|unset|revert|revert-layer)$/i;

  function containerPrelude(prelude) {
    const list = splitTop(prelude, ',');
    let first = null;

    for (const item of list) {
      if (!item) return null;

      let i = 0;
      let name = '';
      const m = /^(--[\w\u0080-￿-]*|-?[a-zA-Z_\u0080-￿][\w\u0080-￿-]*)(?![\w(-])/.exec(item);
      if (m && !CONTAINER_KEYWORDS.test(m[1]) && !/^(style|scroll-state)$/i.test(m[1])) {
        name = m[1];
        i = m[0].length;
      }

      const cond = item.slice(i).trim();

      let k = 0;
      let terms = 0;
      let want = 'term';
      let negated = false;
      while (k < cond.length) {
        while (k < cond.length && isSpace(cond.charCodeAt(k)))
          k++;

        if (k >= cond.length) break;

        const w = /^(not|and|or)(?![\w-])/i.exec(cond.slice(k));

        if (w) {
          const op = w[1].toLowerCase();
          if (op === 'not' ? want !== 'term' || terms > 0 || negated : want !== 'op' || negated) return null;

          if (op === 'not') negated = true;
          want = 'term';
          k += w[0].length;
          continue;
        }

        if (want !== 'term') return null;

        const f = /^(style|scroll-state)?\(/i.exec(cond.slice(k));

        if (!f) return null;

        const e = scanTo(cond, k + f[0].length, cond.length, ')');

        if (e >= cond.length || !cond.slice(k + f[0].length, e).trim()) return null;

        k = e + 1;
        terms++;
        want = 'op';
      }

      if (terms && want !== 'op') return null;

      if (negated && terms !== 1) return null;
      if (!name && !terms) return null;

      if (!first) first = [name, terms ? normMediaQuery(cond) : ''];
    }

    return first;
  }

  function parseSheet(text, sheet) {
    return parseRules(stripComments(String(text || '')), null, sheet, false, 'sheet');
  }

  const ML = lh.privateSymbol('media');

  class MediaList {
    constructor(key, get, set) {
      if (key !== KEY) throw illegal();

      defProp(this, ML, { value: { get, set, a: [], n: 0 } });
    }

    _items() {
      const st = this[ML];

      const t = normMedia(st.get() || '');

      st.a = t ? splitTop(t, ',') : [];

      syncIndexes(this, st);
      return st.a;
    }

    get mediaText() { return this._items().join(', '); }

    set mediaText(v) {
      this[ML].set(v == null ? '' : String(v));
      this._items();
    }

    get length() { return this._items().length; }

    item(i) {
      const a = this._items();
      const v = a[Number(i) >>> 0];
      return v === undefined ? null : v;
    }

    appendMedium(m) {
      if (!arguments.length) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'appendMedium' on 'MediaList': ",
          "1 argument required, but only 0 present."
        );
      }

      const q = normMedia(m);
      if (!q) return;

      const a = this._items();
      if (!a.includes(q)) this.mediaText = a.concat(q).join(', ');
    }

    deleteMedium(m) {
      if (!arguments.length) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'deleteMedium' on 'MediaList': ",
          "1 argument required, but only 0 present."
        );
      }

      const q = normMedia(m);

      const a = this._items();
      const i = a.indexOf(q);

      if (i < 0) {
        throw new DOMException("Failed to execute 'deleteMedium' on 'MediaList': Failed to delete '" + m + "'.", 'NotFoundError');
      }

      a.splice(i, 1);
      this.mediaText = a.join(', ');
    }

    toString() {
      return this.mediaText;
    }

    [Symbol.iterator]() {
      return this._items().slice()[Symbol.iterator]();
    }
  }

  const CSSStyleSheet = global.CSSStyleSheet;

  class StyleSheet {
    constructor() {
      throw illegal();
    }
  }

  Object.setPrototypeOf(CSSStyleSheet.prototype, StyleSheet.prototype);
  Object.setPrototypeOf(CSSStyleSheet, StyleSheet);

  const SP = CSSStyleSheet.prototype;

  // disabled: the sheet keeps its rules for scripts and gives the engine none (a page switches themes by turning
  // sheets on and off)
  defProp(SP, 'disabled', {
    get() { return this._off === true; },
    set(v) {
      v = !!v;

      if (v === (this._off === true)) return;

      if (v) this._ensure();
      this._off = v;

      const owner = this.ownerNode;
      if (owner) {
        if (this._engineId) this._engineId = lh.sheetReplace(owner, this._ownText());
      } else {
        sheetChanged(this);
      }
    },
    configurable: true,
    enumerable: true,
  });

  Object.assign(SP, {
    // the text the engine gets; null for its own copy of a sheet whose rules the page may not read
    _ownText() {
      return this._off ? '' : lh.sheetText(this.ownerNode, 2) ? this._rules.map(r => r._text(true)).join('\n') : null;
    },

    _ensure() {
      const owner = this.ownerNode;
      if (!owner) return;

      const id = lh.sheetText(owner, true);
      if (id === this._engineId) return;

      const info = id ? lh.sheetText(owner) : null;

      this._engineId = id;
      this._pending = false;
      this._setRules(info ? parseSheet(info[0], this) : []);
    },

    _setRules(rules) {
      for (const r of this._rules)
        if (r instanceof CSSRule && r._sheet === this) setSheet(r, null);

      this._rules = rules;

      if (this._list) {
        this._list[RL].a = rules;
        syncIndexes(this._list, this._list[RL]);
      }
    },

    _access(what) {
      const owner = this.ownerNode;
      if (owner && !lh.sheetText(owner, 2)) {
        throw new DOMException(`Failed to read the '${what}' property from 'CSSStyleSheet': Cannot access rules`, 'SecurityError');
      }
    },

    _ruleList() {
      this._ensure();

      if (!this._list) this._list = new CSSRuleList(KEY, this._rules);
      else if (this._list[RL].a !== this._rules) {
        this._list[RL].a = this._rules;
        syncIndexes(this._list, this._list[RL]);
      }

      return this._list;
    },

    _rebuild() {
      this._pending = false;

      const owner = this.ownerNode;
      if (owner) {
        if (!this._engineId) return;
        this._engineId = lh.sheetReplace(owner, this._ownText());
      } else {
        sheetChanged(this);
      }
    },

    // ignored for rules the engine replaced with new text
    _rulesChanged() {
      const owner = this.ownerNode;
      if (owner) {
        const id = lh.sheetText(owner, true);
        if (!id || id !== this._engineId) return;
      }

      this._rebuild();
    },

    // an insert before other rules rebuilds the sheet after the script, since inserts come in bursts
    _added(rule, last) {
      if (this._off) return;

      const owner = this.ownerNode;
      const text = rule._text(true);
      const simple = !this._mediaText && !(rule instanceof CSSImportRule) &&
        !(rule instanceof CSSLayerStatementRule) &&
        !(rule instanceof CSSNamespaceRule);

      if (owner) {
        if (!this._engineId) return;

        if (owner.localName !== 'style' || !simple) {
          this._rebuild();
          return;
        }

        const media = owner.getAttribute('media');
        lh.addStyleSheet(text, media ? media : undefined, lh.treeScope(owner), this._engineId);
      } else if (simple) {
        sheetChanged(this, text);
      } else {
        this._rebuild();
        return;
      }

      if (!last && !this._pending) {
        this._pending = true;

        lh.ownTimers.queueMicrotask(() => {
          if (!this._pending) return;

          const owner = this.ownerNode;
          if (owner) {
            const id = lh.sheetText(owner, true);
            if (!id || id !== this._engineId) {
              this._pending = false;
              return;
            }
          }

          this._rebuild();
        });
      }
    },

    insertRule(rule, index = undefined) {
      this._access('cssRules');
      this._ensure();

      const at = insertInto(this, 'CSSStyleSheet', rule, index, false, true);

      this._ruleList();
      this._added(this._rules[at], at === this._rules.length - 1);

      return at;
    },

    deleteRule(index) {
      this._access('cssRules');
      this._ensure();

      deleteFrom(this, 'CSSStyleSheet', index);

      this._ruleList();
      this._rebuild();
    },

    addRule(selector, style, index) {
      this._ensure();
      const n = this._rules.length;

      this.insertRule(String(selector) + ' { ' + (style === undefined ? '' : String(style)) + ' }', index === undefined ? n : index);

      return -1;
    },

    removeRule(index) { this.deleteRule(index === undefined ? 0 : index); },

    replaceSync(text) {
      const refused = replaceRefused(this, 'replaceSync');
      if (refused) throw refused;

      this._setRules(parseSheet(text, this).filter(r => !(r instanceof CSSImportRule)));

      this._ruleList();
      this._rebuild();
    },

    replace(text) {
      const refused = replaceRefused(this, 'replace');
      if (refused) return Promise.reject(refused);

      try {
        this.replaceSync(text);
      } catch (e) {
        return Promise.reject(e);
      }

      return Promise.resolve(this);
    },
  });

  for (const name of [
    'insertRule',
    'deleteRule',
    'addRule',
    'removeRule',
    'replaceSync',
    'replace',
    '_ensure',
    '_setRules',
    '_ownText',
    '_access',
    '_ruleList',
    '_rebuild',
    '_rulesChanged',
    '_added'
  ]) {
    defProp(SP, name, { value: SP[name], writable: true, configurable: true, enumerable: name[0] !== '_' });
  }

  // grouping rule code reads _kids, so alias it to the sheet's _rules
  defProp(SP, '_kids', { get() { return this._rules; }, set(v) { this._rules = v; }, configurable: true });

  defGetter(SP, 'cssRules', function () {
    this._access('cssRules');
    return this._ruleList();
  });

  defGetter(SP, 'rules', function () {
    this._access('rules');
    return this._ruleList();
  });

  defGetter(SP, 'ownerRule', function () { return this._ownerRule || null; });
  defGetter(StyleSheet.prototype, 'type', function () { return 'text/css'; });

  defGetter(StyleSheet.prototype, 'href', function () {
    const owner = this.ownerNode;
    if (this._href) return this._href;
    return owner && owner.localName === 'link' ? owner.href || null : null;
  });

  defGetter(StyleSheet.prototype, 'title', function () {
    const owner = this.ownerNode;
    const t = owner ? owner.getAttribute('title') : null;
    return t ? t : null;
  });

  defGetter(StyleSheet.prototype, 'media', function () {
    if (!this._mediaList) {
      const owner = this.ownerNode;
      this._mediaList = owner
        ? new MediaList(KEY, () => owner.getAttribute('media') || '', (v) => { owner.setAttribute('media', v); })
        : new MediaList(KEY, () => this._mediaText || '', (v) => {
          this._mediaText = v;
          this._rebuild();
        });
    }

    return this._mediaList;
  }, function (v) {
    this.media.mediaText = v;
  });

  const UNITS = new Map();

  const unitDef = (cat, canon, list) => {
    for (const [u, f] of list)
      UNITS.set(u, { cat, factor: f, canon });
  };

  unitDef('number', 'number', [['number', 1]]);
  unitDef('percent', 'percent', [['percent', 1]]);
  unitDef('length', 'px', [['px', 1], ['cm', 96 / 2.54], ['mm', 96 / 25.4], ['q', 96 / 101.6], ['in', 96], ['pt', 96 / 72], ['pc', 16]]);
  unitDef('length', null, ['em', 'rem', 'ex', 'rex', 'cap', 'rcap', 'ch', 'rch', 'ic', 'ric', 'lh', 'rlh', 'vw', 'vh', 'vi', 'vb', 'vmin',
    'vmax', 'svw', 'svh', 'svi', 'svb', 'svmin', 'svmax', 'lvw', 'lvh', 'lvi', 'lvb', 'lvmin', 'lvmax', 'dvw', 'dvh', 'dvi', 'dvb',
    'dvmin', 'dvmax', 'cqw', 'cqh', 'cqi', 'cqb', 'cqmin', 'cqmax'].map(u => [u, null]));
  unitDef('angle', 'deg', [['deg', 1], ['grad', 0.9], ['rad', 180 / Math.PI], ['turn', 360]]);
  unitDef('time', 's', [['s', 1], ['ms', 0.001]]);
  unitDef('frequency', 'hz', [['hz', 1], ['khz', 1000]]);
  unitDef('resolution', 'dppx', [['dppx', 1], ['x', 1], ['dpi', 1 / 96], ['dpcm', 2.54 / 96]]);
  unitDef('flex', 'fr', [['fr', 1]]);

  const BASE_TYPES = ['length', 'angle', 'time', 'frequency', 'resolution', 'flex', 'percent'];

  function unitOf(u, method) {
    const s = String(u).toLowerCase();
    const n = s === '%' ? null : s;

    if (n === null || !UNITS.has(n)) throw new TypeError(`Failed to ${method}: Invalid unit: ${u}`);

    return n;
  }

  // 6 significant digits
  const fmt = v => {
    if (v === 0) return '0';

    const r = parseFloat(v.toPrecision(6));
    return String(r);
  };

  // types: { length: 1, ..., percentHint }
  function unitType(unit) {
    const c = UNITS.get(unit).cat;
    const t = {};

    if (c !== 'number') t[c] = 1;
    return t;
  }

  const exps = t => {
    const o = {};
    for (const b of BASE_TYPES)
      if (t[b]) o[b] = t[b];

    return o;
  };

  const sameExps = (a, b) => BASE_TYPES.every(k => (a[k] || 0) === (b[k] || 0));

  function applyHint(t, hint) {
    const o = Object.assign({}, t);
    if (!o.percentHint) {
      if (o.percent) {
        o[hint] = (o[hint] || 0) + o.percent;
        o.percent = 0;
      }
    }

    o.percentHint = hint;
    return o;
  }

  function addTypes(a, b) {
    if (a.percentHint && b.percentHint && a.percentHint !== b.percentHint) return null;
    if (a.percentHint && !b.percentHint) b = applyHint(b, a.percentHint);
    else if (b.percentHint && !a.percentHint) a = applyHint(a, b.percentHint);

    if (sameExps(a, b)) return Object.assign(exps(a), a.percentHint ? { percentHint: a.percentHint } : {});

    const hasPercent = a.percent || b.percent;
    const hasOther = BASE_TYPES.some(k => k !== 'percent' && (a[k] || b[k]));

    if (hasPercent && hasOther) {
      for (const hint of BASE_TYPES) {
        if (hint === 'percent') continue;

        const a2 = applyHint(a, hint);
        const b2 = applyHint(b, hint);
        if (sameExps(a2, b2)) return Object.assign(exps(a2), { percentHint: hint });
      }
    }

    return null;
  }

  function multiplyTypes(a, b) {
    if (a.percentHint && b.percentHint && a.percentHint !== b.percentHint) return null;

    if (a.percentHint && !b.percentHint) b = applyHint(b, a.percentHint);
    else if (b.percentHint && !a.percentHint) a = applyHint(a, b.percentHint);

    const o = {};
    for (const k of BASE_TYPES) {
      const v = (a[k] || 0) + (b[k] || 0);
      if (v) o[k] = v;
    }

    if (a.percentHint) o.percentHint = a.percentHint;

    return o;
  }

  function invertType(t) {
    const o = {};
    for (const k of BASE_TYPES)
      if (t[k]) o[k] = -t[k];

    if (t.percentHint) o.percentHint = t.percentHint;

    return o;
  }

  class CSSStyleValue {
    constructor(key) {
      if (key !== KEY) throw illegal();
    }

    toString() {
      return this._css !== undefined ? this._css : '';
    }

    static parse(property, text) {
      return parseStyleValue(property, text, false, 'parse');
    }

    static parseAll(property, text) {
      return parseStyleValue(property, text, true, 'parseAll');
    }
  }

  const rectify = (v, method) => {
    if (v instanceof CSSNumericValue) return v;

    if (typeof v === 'number') return new CSSUnitValue(v, 'number');

    throw new TypeError(`Failed to execute '${method}' on 'CSSNumericValue': Failed to convert value to 'CSSNumericValue'.`);
  };

  class CSSNumericValue extends CSSStyleValue {
    constructor(key) {
      super(key);
      if (new.target === CSSNumericValue) throw illegal();
    }

    type() {
      const t = this._type;
      const o = exps(t);

      for (const b of BASE_TYPES)
        if (o[b] === undefined) delete o[b];

      if (t.percentHint) o.percentHint = t.percentHint;

      return o;
    }

    add(...values) {
      const items = (this instanceof CSSMathSum ? [...this._values] : [this]).concat(values.map(v => rectify(v, 'add')));

      if (items.every(x => x instanceof CSSUnitValue && x._unit === items[0]._unit)) {
        return new CSSUnitValue(items.reduce((s, x) => s + x._value, 0), items[0]._unit);
      }

      return mathOf(CSSMathSum, items, 'add');
    }

    sub(...values) {
      return this.add(...values.map(v => {
        v = rectify(v, 'sub');

        return v instanceof CSSUnitValue ? new CSSUnitValue(-v._value, v._unit)
          : v instanceof CSSMathNegate ? v._value
            : new CSSMathNegate(v);
      }));
    }

    mul(...values) {
      const items = (this instanceof CSSMathProduct ? [...this._values] : [this]).concat(values.map(v => rectify(v, 'mul')));

      if (items.every(x => x instanceof CSSUnitValue)) {
        const units = items.filter(x => x._unit !== 'number');
        const prod = items.reduce((s, x) => s * x._value, 1);

        if (units.length === 0) return new CSSUnitValue(prod, 'number');
        if (units.length === 1) return new CSSUnitValue(prod, units[0]._unit);
      }

      return mathOf(CSSMathProduct, items, 'mul');
    }

    div(...values) {
      return this.mul(...values.map(v => {
        v = rectify(v, 'div');

        if (v instanceof CSSUnitValue && v._unit === 'number') {
          if (v._value === 0) {
            throw lh.bindingError(RangeError, "Failed to execute 'div' on 'CSSNumericValue': ", "Can't divide-by-zero");
          }

          return new CSSUnitValue(1 / v._value, 'number');
        }

        return v instanceof CSSMathInvert ? v._value : new CSSMathInvert(v);
      }));
    }

    min(...values) {
      return this._minmax(values, CSSMathMin, Math.min, 'min');
    }

    max(...values) {
      return this._minmax(values, CSSMathMax, Math.max, 'max');
    }

    _minmax(values, cls, fn, method) {
      const items = (this instanceof cls ? [...this._values] : [this]).concat(values.map(v => rectify(v, method)));

      if (items.every(x => x instanceof CSSUnitValue && x._unit === items[0]._unit)) {
        return new CSSUnitValue(fn(...items.map(x => x._value)), items[0]._unit);
      }

      return mathOf(cls, items, method);
    }

    equals(...values) {
      return values.every(v => numericEquals(this, rectify(v, 'equals')));
    }

    to(unit) {
      const u = unitOf(unit, "execute 'to' on 'CSSNumericValue'");

      let sum;

      try {
        sum = this.toSum(u);
      } catch (e) {
        throw new TypeError(`Failed to execute 'to' on 'CSSNumericValue': Cannot convert to ${u}`);
      }

      return sum._values[0];
    }

    toSum(...units) {
      units = units.map(u => {
        try {
          return unitOf(u, '');
        } catch (e) {
          throw new DOMException(`Failed to execute 'toSum' on 'CSSNumericValue': Invalid unit for conversion: ${u}`, 'SyntaxError');
        }
      });

      const terms = sumTerms(this);
      const fail = () => lh.bindingError(
        TypeError,
        "Failed to execute 'toSum' on 'CSSNumericValue': ",
        "Cannot convert to a sum"
      );

      if (!terms) throw fail();

      const single = [];
      for (const t of terms) {
        const keys = Object.keys(t.u);

        if (keys.length > 1 || (keys.length === 1 && t.u[keys[0]] !== 1)) throw fail();

        single.push({ v: t.v, unit: keys.length ? keys[0] : 'number' });
      }

      if (!units.length) {
        single.sort((a, b) => (a.unit < b.unit ? -1 : a.unit > b.unit ? 1 : 0));

        return new CSSMathSum(...single.map(t => new CSSUnitValue(t.v, t.unit)));
      }

      const out = [];
      for (const unit of units) {
        const d = UNITS.get(unit);
        let v = 0;

        for (let i = single.length - 1; i >= 0; i--) {
          const t = single[i];
          const td = UNITS.get(t.unit);

          if (t.unit === unit) v += t.v;
          else if (d.factor !== null && td.factor !== null && td.canon === d.canon && td.cat === d.cat) {
            v += t.v * td.factor / d.factor;
          } else continue;

          single.splice(i, 1);
        }

        out.push(new CSSUnitValue(v, unit));
      }

      if (single.length) throw fail();

      return new CSSMathSum(...out);
    }

    static parse(text) {
      return parseNumeric(String(text), true);
    }
  }

  class CSSUnitValue extends CSSNumericValue {
    constructor(value, unit) {
      super(KEY);
      if (arguments.length < 2) {
        throw new TypeError(`Failed to construct 'CSSUnitValue': 2 arguments required, but only ${arguments.length} present.`);
      }

      value = Number(value);

      if (!isFinite(value)) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSUnitValue': ", "The provided double value is non-finite.");
      }

      this._value = value;
      this._unit = unitOf(unit, "construct 'CSSUnitValue'");
      this._type = unitType(this._unit);
    }

    get value() { return this._value; }

    set value(v) {
      v = Number(v);

      if (!isFinite(v)) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'value' property on 'CSSUnitValue': ",
          "The provided double value is non-finite."
        );
      }

      this._value = v;
    }

    get unit() { return this._unit; }

    toString() {
      return fmt(this._value) + (this._unit === 'number' ? '' : this._unit === 'percent' ? '%' : this._unit);
    }
  }

  const NA = lh.privateSymbol('values');

  class CSSNumericArray {
    constructor(key, values) {
      if (key !== KEY) throw illegal();

      defProp(this, NA, { value: values });
      values.forEach((v, i) => defProp(this, i, { value: v, enumerable: true }));
    }

    get length() { return this[NA].length; }

    [Symbol.iterator]() {
      return this[NA][Symbol.iterator]();
    }

    entries() {
      return this[NA].entries();
    }

    keys() {
      return this[NA].keys();
    }

    values() {
      return this[NA].values();
    }

    forEach(fn, thisArg) {
      this[NA].forEach((v, i) => fn.call(thisArg, v, i, this));
    }
  }

  class CSSMathValue extends CSSNumericValue {
    constructor(key) {
      super(key);
      if (new.target === CSSMathValue) throw illegal();
    }

    get operator() { return this._op; }

    toString() {
      return serializeMath(this, false, false);
    }
  }

  function mathOf(cls, items, method) {
    try {
      return new cls(...items);
    } catch (e) {
      if (e instanceof TypeError) throw new TypeError(`Failed to execute '${method}' on 'CSSNumericValue': Incompatible types`);

      throw e;
    }
  }

  function variadicMath(self, args, op, combine, name) {
    if (!args.length) throw new DOMException(`Failed to construct '${name}': Arguments can't be empty.`, 'SyntaxError');

    const values = args.map(v => rectify(v, name));

    let t = values[0]._type;
    for (let i = 1; i < values.length && t; i++)
      t = combine(t, values[i]._type);

    if (!t) throw new TypeError(`Failed to construct '${name}': Incompatible types`);

    self._op = op;
    self._values = values;
    self._type = t;
  }

  class CSSMathSum extends CSSMathValue {
    constructor(...args) {
      super(KEY);
      variadicMath(this, args, 'sum', addTypes, 'CSSMathSum');
    }

    get values() { return this._arr || (this._arr = new CSSNumericArray(KEY, this._values)); }
  }

  class CSSMathProduct extends CSSMathValue {
    constructor(...args) {
      super(KEY);
      variadicMath(this, args, 'product', multiplyTypes, 'CSSMathProduct');
    }

    get values() { return this._arr || (this._arr = new CSSNumericArray(KEY, this._values)); }
  }

  class CSSMathMin extends CSSMathValue {
    constructor(...args) {
      super(KEY);
      variadicMath(this, args, 'min', addTypes, 'CSSMathMin');
    }

    get values() { return this._arr || (this._arr = new CSSNumericArray(KEY, this._values)); }
  }

  class CSSMathMax extends CSSMathValue {
    constructor(...args) {
      super(KEY);
      variadicMath(this, args, 'max', addTypes, 'CSSMathMax');
    }

    get values() { return this._arr || (this._arr = new CSSNumericArray(KEY, this._values)); }
  }

  class CSSMathClamp extends CSSMathValue {
    constructor(lower, value, upper) {
      super(KEY);
      if (arguments.length < 3) {
        throw new TypeError(`Failed to construct 'CSSMathClamp': 3 arguments required, but only ${arguments.length} present.`);
      }

      const v = [lower, value, upper].map(x => rectify(x, 'CSSMathClamp'));

      const t = addTypes(v[0]._type, v[1]._type);
      const t2 = t && addTypes(t, v[2]._type);

      if (!t2) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSMathClamp': ", "Incompatible types");
      }

      this._op = 'clamp';
      this._values = v;
      this._type = t2;
    }

    get lower() { return this._values[0]; }
    get value() { return this._values[1]; }
    get upper() { return this._values[2]; }
  }

  class CSSMathNegate extends CSSMathValue {
    constructor(value) {
      super(KEY);
      this._value = rectify(value, 'CSSMathNegate');
      this._op = 'negate';
      this._type = this._value._type;
    }

    get value() { return this._value; }
  }

  class CSSMathInvert extends CSSMathValue {
    constructor(value) {
      super(KEY);
      this._value = rectify(value, 'CSSMathInvert');
      this._op = 'invert';
      this._type = invertType(this._value._type);
    }

    get value() { return this._value; }
  }

  function serializeMath(v, nested, parenless) {
    if (v instanceof CSSUnitValue) return v.toString();
    if (v instanceof CSSMathMin || v instanceof CSSMathMax || v instanceof CSSMathClamp) {
      return v._op + '(' + v._values.map(x => serializeMath(x, false, true)).join(', ') + ')';
    }

    const open = !nested ? 'calc(' : parenless ? '' : '(';
    let s = open;

    if (v instanceof CSSMathSum) {
      s += serializeMath(v._values[0], true, false);
      for (let i = 1; i < v._values.length; i++) {
        const x = v._values[i];
        s += x instanceof CSSMathNegate
          ? ' - ' + serializeMath(x._value, true, false)
          : ' + ' + serializeMath(x, true, false);
      }
    } else if (v instanceof CSSMathNegate) s += '-' + serializeMath(v._value, true, false);
    else if (v instanceof CSSMathProduct) {
      s += serializeMath(v._values[0], true, false);
      for (let i = 1; i < v._values.length; i++) {
        const x = v._values[i];
        s += x instanceof CSSMathInvert
          ? ' / ' + serializeMath(x._value, true, false)
          : ' * ' + serializeMath(x, true, false);
      }
    } else if (v instanceof CSSMathInvert) s += '1 / ' + serializeMath(v._value, true, false);

    return open ? s + ')' : s;
  }

  function numericEquals(a, b) {
    if (a.constructor !== b.constructor) return false;

    if (a instanceof CSSUnitValue) return a._value === b._value && a._unit === b._unit;

    if (a instanceof CSSMathNegate || a instanceof CSSMathInvert) return numericEquals(a._value, b._value);

    return a._values.length === b._values.length && a._values.every((x, i) => numericEquals(x, b._values[i]));
  }

  // Value as a sum of terms [{ v, u: { unit: power } }] in canonical units; null if it isn't a sum (min, max)
  function sumTerms(x, keep) {
    const merge = (terms) => {
      const out = [];
      for (const t of terms) {
        const key = Object.keys(t.u).sort().map(k => k + t.u[k]).join(',');

        const o = out.find(q => q.key === key);
        if (o) o.v += t.v;
        else out.push({ v: t.v, u: t.u, key });
      }

      return out;
    };

    if (x instanceof CSSUnitValue) {
      const d = UNITS.get(x._unit);

      if (x._unit === 'number') return [{ v: x._value, u: {} }];

      if (!keep && d.factor !== null && d.canon) return [{ v: x._value * d.factor, u: { [d.canon]: 1 } }];

      return [{ v: x._value, u: { [x._unit]: 1 } }];
    }

    if (x instanceof CSSMathSum) {
      const all = [];

      for (const c of x._values) {
        const t = sumTerms(c, keep);

        if (!t) return null;

        all.push(...t);
      }

      return merge(all);
    }

    if (x instanceof CSSMathNegate) {
      const t = sumTerms(x._value, keep);
      return t && t.map(q => ({ v: -q.v, u: q.u }));
    }

    if (x instanceof CSSMathProduct) {
      let acc = [{ v: 1, u: {} }];

      for (const c of x._values) {
        const t = sumTerms(c, keep);

        if (!t) return null;

        const next = [];

        for (const a of acc) {
          for (const b of t) {
            const u = Object.assign({}, a.u);
            for (const k in b.u) {
              u[k] = (u[k] || 0) + b.u[k];
              if (!u[k]) delete u[k];
            }

            next.push({ v: a.v * b.v, u });
          }
        }

        acc = merge(next);
      }

      return acc;
    }

    if (x instanceof CSSMathInvert) {
      const t = sumTerms(x._value, keep);

      if (!t || t.length !== 1) return null;

      const u = {};

      for (const k in t[0].u)
        u[k] = -t[0].u[k];

      return [{ v: 1 / t[0].v, u }];
    }

    return null;
  }

  // matches Chrome: calc() is simplified to a sum
  function numTokens(s) {
    const out = [];
    const re = /\s*(?:([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|[a-zA-Z]+)?|([a-zA-Z-]+)\(|([()*/,+-]))/gy;
    let m;
    re.lastIndex = 0;

    while (re.lastIndex < s.length) {
      const at = re.lastIndex;
      m = re.exec(s);

      if (!m) {
        if (s.slice(at).trim() === '') break;
        return null;
      }

      if (m[1] !== undefined) {
        out.push({
          num: parseFloat(m[1]),
          unit: m[2] === undefined ? 'number' : m[2] === '%' ? 'percent' : m[2].toLowerCase(),
          signed: /^[+-]/.test(m[1])
        });
      } else if (m[3] !== undefined) out.push({ fn: m[3].toLowerCase() });
      else out.push({ op: m[4] });
    }

    return out;
  }

  function parseNumeric(text, top) {
    const err = () => new DOMException("Failed to execute 'parse' on 'CSSNumericValue': Invalid math expression", 'SyntaxError');

    const toks = numTokens(text.trim());
    if (!toks || !toks.length) throw err();

    let p = 0;

    const peek = () => toks[p];

    const unitValue = (t) => {
      if (!UNITS.has(t.unit)) throw err();

      return new CSSUnitValue(t.num, t.unit);
    };

    // tree: { k: 'v', value } | { k: 'sum', items: [{ neg, node }] } | { k: 'prod', items: [{ inv, node }] }
    //   | { k: 'fn', name, args }
    function expr() {
      const items = [{ neg: false, node: term() }];

      for (; ;) {
        const t = peek();
        if (t && t.op && (t.op === '+' || t.op === '-')) {
          p++;
          items.push({ neg: t.op === '-', node: term() });
          continue;
        }

        // in "1px -2px" a signed number after a value is an addition
        if (t && t.num !== undefined && t.signed) {
          p++;
          const v = { k: 'v', value: unitValue({ num: Math.abs(t.num), unit: t.unit }) };
          items.push({ neg: t.num < 0, node: v });
          continue;
        }

        break;
      }

      return items.length === 1 && !items[0].neg ? items[0].node : { k: 'sum', items };
    }

    function term() {
      const items = [{ inv: false, node: factor() }];

      for (; ;) {
        const t = peek();
        if (t && t.op && (t.op === '*' || t.op === '/')) {
          p++;
          items.push({ inv: t.op === '/', node: factor() });
          continue;
        }

        break;
      }

      return items.length === 1 ? items[0].node : { k: 'prod', items };
    }

    function factor() {
      const t = toks[p++];
      if (!t) throw err();

      if (t.num !== undefined) return { k: 'v', value: unitValue(t) };

      if (t.op === '(') {
        const e = expr();
        if (!toks[p] || toks[p++].op !== ')') throw err();

        return e;
      }

      if (t.fn) return fn(t.fn);

      throw err();
    }

    function fn(name) {
      if (!['calc', 'min', 'max', 'clamp', '-webkit-calc'].includes(name)) throw err();

      const args = [expr()];

      while (peek() && peek().op === ',') {
        p++;
        args.push(expr());
      }

      if (!toks[p] || toks[p++].op !== ')') throw err();

      if ((name === 'calc' || name === '-webkit-calc') && args.length !== 1) throw err();
      if (name === 'clamp' && args.length !== 3) throw err();

      return { k: 'fn', name: name === '-webkit-calc' ? 'calc' : name, args };
    }

    const tree = factor();

    if (p !== toks.length) throw err();

    if (tree.k === 'v') return tree.value;
    if (tree.k !== 'fn') throw err();

    try {
      return build(tree, true);
    } catch (e) {
      if (e instanceof TypeError) throw err();
      throw e;
    }
  }

  function build(n, top) {
    if (n.k === 'v') return n.value;

    if (n.k === 'fn') {
      if (n.name === 'calc') {
        const inner = n.args[0];
        const typed = build(inner, false);
        const terms = sumTerms(typed, true);

        if (terms && terms.every(t => Object.keys(t.u).length <= 1 && Object.values(t.u).every(e => e === 1))) {
          const vals = terms.map((t, i) => {
            const unit = Object.keys(t.u)[0] || 'number';
            return i > 0 && t.v < 0 ? new CSSMathNegate(new CSSUnitValue(-t.v, unit)) : new CSSUnitValue(t.v, unit);
          });

          return new CSSMathSum(...vals);
        }

        return typed instanceof CSSMathValue ? typed : new CSSMathSum(typed);
      }

      const args = n.args.map(a => build(a, false));

      return n.name === 'min' ? new CSSMathMin(...args)
        : n.name === 'max' ? new CSSMathMax(...args)
          : new CSSMathClamp(...args);
    }

    if (n.k === 'sum') {
      return new CSSMathSum(...n.items.map(it => (it.neg ? new CSSMathNegate(build(it.node, false)) : build(it.node, false))));
    }

    if (n.k === 'prod') {
      return new CSSMathProduct(...n.items.map(it => (it.inv ? new CSSMathInvert(build(it.node, false)) : build(it.node, false))));
    }

    throw new TypeError('bad tree');
  }

  class CSSKeywordValue extends CSSStyleValue {
    constructor(value) {
      super(KEY);

      value = String(value);

      if (!value) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSKeywordValue': ",
          "CSSKeywordValue does not support empty strings"
        );
      }

      this._v = value;
    }

    get value() { return this._v; }

    set value(v) {
      v = String(v);

      if (!v) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'value' property on 'CSSKeywordValue': ",
          "CSSKeywordValue does not support empty strings"
        );
      }

      this._v = v;
    }

    toString() {
      return this._v;
    }
  }

  class CSSImageValue extends CSSStyleValue { }

  class CSSPositionValue extends CSSStyleValue {
    constructor(x, y) {
      super(KEY);
      if (!(x instanceof CSSNumericValue) || !(y instanceof CSSNumericValue)) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSPositionValue': ", "Must pass length or percentage");
      }

      this._x = x;
      this._y = y;
    }

    get x() { return this._x; }
    set x(v) { this._x = v; }
    get y() { return this._y; }
    set y(v) { this._y = v; }

    toString() {
      return this._x + ' ' + this._y;
    }
  }

  class CSSVariableReferenceValue {
    constructor(variable, fallback) {
      variable = String(variable);

      if (!variable.startsWith('--')) throw new TypeError(`Failed to construct 'CSSVariableReferenceValue': Invalid custom property name`);

      if (fallback != null && !(fallback instanceof CSSUnparsedValue)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSVariableReferenceValue': ",
          "parameter 2 is not of type 'CSSUnparsedValue'."
        );
      }

      this._var = variable;
      this._fallback = fallback == null ? null : fallback;
    }

    get variable() { return this._var; }

    set variable(v) {
      v = String(v);

      if (!v.startsWith('--')) {
        throw lh.bindingError(
          TypeError,
          "Failed to set the 'variable' property on 'CSSVariableReferenceValue': ",
          "Invalid custom property name"
        );
      }

      this._var = v;
    }

    get fallback() { return this._fallback; }

    toString() {
      return 'var(' + this._var + (this._fallback ? ',' + this._fallback : '') + ')';
    }
  }

  const UV = lh.privateSymbol('members');

  class CSSUnparsedValue extends CSSStyleValue {
    constructor(members) {
      super(KEY);
      if (members == null || typeof members[Symbol.iterator] !== 'function') {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSUnparsedValue': ",
          "The provided value cannot be converted to a sequence."
        );
      }

      const a = [];

      for (const m of members)
        a.push(m instanceof CSSVariableReferenceValue ? m : String(m));

      defProp(this, UV, { value: a });

      a.forEach((m, i) => defProp(this, i, {
        get: () => this[UV][i],
        set: (v) => {
          this[UV][i] = v instanceof CSSVariableReferenceValue ? v : String(v);
        },
        enumerable: true,
        configurable: true
      }));
    }

    get length() { return this[UV].length; }

    [Symbol.iterator]() {
      return this[UV][Symbol.iterator]();
    }

    entries() {
      return this[UV].entries();
    }

    keys() {
      return this[UV].keys();
    }

    values() {
      return this[UV].values();
    }

    forEach(fn, thisArg) {
      this[UV].forEach((v, i) => fn.call(thisArg, v, i, this));
    }

    toString() {
      if (this._css !== undefined) return this._css;

      let s = '';

      for (const m of this[UV]) {
        const t = String(m);
        if (s && /[\w-]$/.test(s) && /^[\w-]/.test(t)) s += '/**/';
        s += t;
      }

      return s;
    }
  }

  function unparsed(text) {
    const members = [];
    let i = 0;
    let cur = '';

    while (i < text.length) {
      const m = /^var\(\s*/i.exec(text.slice(i));
      if (m && (i === 0 || !/[\w-]/.test(text[i - 1]))) {
        const e = scanTo(text, i + m[0].length, text.length, ')');
        const inner = text.slice(i + m[0].length, e);
        const c = scanTo(inner, 0, inner.length, ',');
        const name = inner.slice(0, c).trim();

        if (cur) members.push(cur);
        cur = '';

        const fb = c < inner.length ? unparsed(inner.slice(c + 1)) : null;
        try {
          members.push(new CSSVariableReferenceValue(name, fb));
        } catch (err) {
          cur = text.slice(i, e + 1);
        }

        i = e + 1;
        continue;
      }

      cur += text[i++];
    }

    if (cur) members.push(cur);

    const v = new CSSUnparsedValue(members);
    v._css = text;

    return v;
  }

  class CSSTransformComponent {
    constructor(key) {
      if (key !== KEY) throw illegal();
      this._is2D = true;
    }

    get is2D() { return this._is2D; }
    set is2D(v) { this._is2D = !!v; }

    // _matrix(): six numbers while is2D, sixteen otherwise
    toMatrix() {
      const m = this._matrix();
      return new global.DOMMatrix(m);
    }

    toString() {
      return '';
    }
  }

  const isLength = v => v instanceof CSSNumericValue && addTypes(v._type, { length: 1 }) !== null && !v._type.angle;
  const isAngle = v => v instanceof CSSNumericValue && sameExps(v._type, { angle: 1 });

  const px = (v, what) => {
    if (v instanceof CSSUnitValue && v._unit === 'number') return v._value;

    try {
      return v.to('px')._value;
    } catch (e) {
      throw new TypeError(`Failed to execute 'toMatrix' on '${what}': The ${what} contains relative units`);
    }
  };

  const rad = v => v.to('rad')._value;

  const numArg = (v, name) => {
    v = typeof v === 'number' ? new CSSUnitValue(v, 'number') : v;
    if (!(v instanceof CSSNumericValue) || !sameExps(v._type, {})) {
      throw new TypeError(`Failed to construct '${name}': Must specify a number`);
    }

    return v;
  };

  class CSSTranslate extends CSSTransformComponent {
    constructor(x, y, z) {
      super(KEY);
      if (!isLength(x) || !isLength(y) || (z !== undefined && (!isLength(z) || z._type.percent))) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSTranslate': ",
          "Must pass length or percentage to X and Y and length to Z"
        );
      }

      this._x = x;
      this._y = y;
      this._z = z === undefined ? new CSSUnitValue(0, 'px') : z;
      this._is2D = z === undefined;
    }

    get x() { return this._x; }
    set x(v) { this._x = v; }
    get y() { return this._y; }
    set y(v) { this._y = v; }
    get z() { return this._z; }
    set z(v) { this._z = v; }

    _matrix() {
      const x = px(this._x, 'CSSTranslate');
      const y = px(this._y, 'CSSTranslate');
      return this._is2D ? [1, 0, 0, 1, x, y] : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, px(this._z, 'CSSTranslate'), 1];
    }

    toString() {
      return this._is2D ? `translate(${this._x}, ${this._y})` : `translate3d(${this._x}, ${this._y}, ${this._z})`;
    }
  }

  class CSSRotate extends CSSTransformComponent {
    constructor(a, b, c, d) {
      super(KEY);
      if (arguments.length === 1) {
        if (!isAngle(a)) {
          throw lh.bindingError(TypeError, "Failed to construct 'CSSRotate': ", "Must pass an angle to CSSRotate");
        }

        this._x = new CSSUnitValue(0, 'number');
        this._y = new CSSUnitValue(0, 'number');
        this._z = new CSSUnitValue(1, 'number');
        this._angle = a;
      } else {
        if (!isAngle(d)) {
          throw lh.bindingError(TypeError, "Failed to construct 'CSSRotate': ", "Must pass an angle to CSSRotate");
        }

        this._x = numArg(a, 'CSSRotate');
        this._y = numArg(b, 'CSSRotate');
        this._z = numArg(c, 'CSSRotate');
        this._angle = d;
        this._is2D = false;
      }
    }

    get angle() { return this._angle; }
    set angle(v) { this._angle = v; }
    get x() { return this._x; }
    get y() { return this._y; }
    get z() { return this._z; }

    _matrix() {
      if (!this._is2D) {
        return new global.DOMMatrix().rotateAxisAngle(
          px(this._x, 'CSSRotate'),
          px(this._y, 'CSSRotate'),
          px(this._z, 'CSSRotate'),
          this._angle.to('deg')._value
        )._v;
      }

      const t = rad(this._angle);
      return [Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0];
    }

    toString() {
      return this._is2D ? `rotate(${this._angle})` : `rotate3d(${this._x}, ${this._y}, ${this._z}, ${this._angle})`;
    }
  }

  class CSSScale extends CSSTransformComponent {
    constructor(x, y, z) {
      super(KEY);
      this._x = numArg(x, 'CSSScale');
      this._y = numArg(y, 'CSSScale');
      this._z = z === undefined ? new CSSUnitValue(1, 'number') : numArg(z, 'CSSScale');
      this._is2D = z === undefined;
    }

    get x() { return this._x; }
    set x(v) { this._x = numArg(v, 'CSSScale'); }
    get y() { return this._y; }
    set y(v) { this._y = numArg(v, 'CSSScale'); }
    get z() { return this._z; }
    set z(v) { this._z = numArg(v, 'CSSScale'); }

    _matrix() {
      const x = px(this._x, 'CSSScale');
      const y = px(this._y, 'CSSScale');
      return this._is2D ? [x, 0, 0, y, 0, 0] : [x, 0, 0, 0, 0, y, 0, 0, 0, 0, px(this._z, 'CSSScale'), 0, 0, 0, 0, 1];
    }

    toString() {
      return this._is2D ? `scale(${this._x}, ${this._y})` : `scale3d(${this._x}, ${this._y}, ${this._z})`;
    }
  }

  class CSSSkew extends CSSTransformComponent {
    constructor(ax, ay) {
      super(KEY);
      if (!isAngle(ax) || !isAngle(ay)) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSSkew': ", "CSSSkew does not support non-angles");
      }

      this._ax = ax;
      this._ay = ay;
    }

    get ax() { return this._ax; }
    set ax(v) { this._ax = v; }
    get ay() { return this._ay; }
    set ay(v) { this._ay = v; }
    get is2D() { return true; }
    set is2D(v) { }

    _matrix() {
      return [1, Math.tan(rad(this._ay)), Math.tan(rad(this._ax)), 1, 0, 0];
    }

    toString() {
      return this._ay instanceof CSSUnitValue && this._ay._value === 0 ? `skew(${this._ax})` : `skew(${this._ax}, ${this._ay})`;
    }
  }

  class CSSSkewX extends CSSTransformComponent {
    constructor(ax) {
      super(KEY);
      if (!isAngle(ax)) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSSkewX': ", "CSSSkewX does not support non-angles");
      }

      this._ax = ax;
    }

    get ax() { return this._ax; }
    set ax(v) { this._ax = v; }
    get is2D() { return true; }
    set is2D(v) { }

    _matrix() {
      return [1, 0, Math.tan(rad(this._ax)), 1, 0, 0];
    }

    toString() {
      return `skewX(${this._ax})`;
    }
  }

  class CSSSkewY extends CSSTransformComponent {
    constructor(ay) {
      super(KEY);
      if (!isAngle(ay)) {
        throw lh.bindingError(TypeError, "Failed to construct 'CSSSkewY': ", "CSSSkewY does not support non-angles");
      }

      this._ay = ay;
    }

    get ay() { return this._ay; }
    set ay(v) { this._ay = v; }
    get is2D() { return true; }
    set is2D(v) { }

    _matrix() {
      return [1, Math.tan(rad(this._ay)), 0, 1, 0, 0];
    }

    toString() {
      return `skewY(${this._ay})`;
    }
  }

  class CSSPerspective extends CSSTransformComponent {
    constructor(length) {
      super(KEY);
      if (typeof length === 'string') length = new CSSKeywordValue(length);

      if (!(length instanceof CSSKeywordValue && length.value === 'none') && !(isLength(length) && !length._type.percent)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSPerspective': ",
          "Must pass length or none to CSSPerspective"
        );
      }

      this._len = length;
      this._is2D = false;
    }

    get length() { return this._len; }
    set length(v) { this._len = v; }
    get is2D() { return false; }
    set is2D(v) { }

    _matrix() {
      const d = this._len instanceof CSSKeywordValue ? 0 : px(this._len, 'CSSPerspective');
      return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, d ? -1 / d : 0, 0, 0, 0, 1];
    }

    toString() {
      return `perspective(${this._len})`;
    }
  }

  class CSSMatrixComponent extends CSSTransformComponent {
    constructor(matrix, options) {
      super(KEY);
      if (!matrix || typeof matrix !== 'object') {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSMatrixComponent': ",
          "parameter 1 is not of type 'DOMMatrixReadOnly'."
        );
      }

      this._m = matrix;
      this._is2D = options && options.is2D !== undefined ? !!options.is2D : matrix.is2D !== false;
    }

    get matrix() { return this._m; }
    set matrix(v) { this._m = v; }

    _matrix() {
      const m = this._m;

      if (this._is2D) return [m.a, m.b, m.c, m.d, m.e, m.f];

      return [m.m11, m.m12, m.m13, m.m14, m.m21, m.m22, m.m23, m.m24, m.m31, m.m32, m.m33, m.m34, m.m41, m.m42, m.m43, m.m44];
    }

    toString() {
      return `matrix${this._is2D ? '' : '3d'}(${this._matrix().map(fmt).join(', ')})`;
    }
  }

  const TV = lh.privateSymbol('transforms');

  class CSSTransformValue extends CSSStyleValue {
    constructor(transforms) {
      super(KEY);
      const a = transforms == null ? null : Array.from(transforms);
      if (!a || !a.length || !a.every(t => t instanceof CSSTransformComponent)) {
        throw lh.bindingError(
          TypeError,
          "Failed to construct 'CSSTransformValue': ",
          "CSSTransformValue must have at least one component"
        );
      }

      defProp(this, TV, { value: a });

      a.forEach((t, i) => defProp(this, i, {
        get: () => this[TV][i],
        set: (v) => {
          if (v instanceof CSSTransformComponent) this[TV][i] = v;
        },
        enumerable: true,
        configurable: true
      }));
    }

    get length() { return this[TV].length; }
    get is2D() { return this[TV].every(t => t.is2D); }

    [Symbol.iterator]() {
      return this[TV][Symbol.iterator]();
    }

    entries() {
      return this[TV].entries();
    }

    keys() {
      return this[TV].keys();
    }

    values() {
      return this[TV].values();
    }

    forEach(fn, thisArg) {
      this[TV].forEach((v, i) => fn.call(thisArg, v, i, this));
    }

    toMatrix() {
      const all = this[TV].map(t => t._matrix());

      if (all.some(n => n.length === 16)) {
        const whole = new global.DOMMatrix();

        for (const n of all)
          whole.multiplySelf(new global.DOMMatrix(n));

        return whole;
      }

      let m = [1, 0, 0, 1, 0, 0];

      for (const n of all) {
        m = [
          m[0] * n[0] + m[2] * n[1],
          m[1] * n[0] + m[3] * n[1],
          m[0] * n[2] + m[2] * n[3],
          m[1] * n[2] + m[3] * n[3],
          m[0] * n[4] + m[2] * n[5] + m[4],
          m[1] * n[4] + m[3] * n[5] + m[5]
        ];
      }

      return new global.DOMMatrix(m);
    }

    toString() {
      return this[TV].map(String).join(' ');
    }
  }

  function parseTransform(text) {
    const out = [];
    const re = /\s*([a-zA-Z0-9]+)\(([^()]*(?:\([^()]*\)[^()]*)*)\)/gy;
    let m;
    const t = text.trim();

    while (re.lastIndex < t.length) {
      m = re.exec(t);
      if (!m) return null;

      const name = m[1].toLowerCase();

      if (name === 'perspective' && m[2].trim().toLowerCase() === 'none') {
        out.push(new CSSPerspective('none'));
        continue;
      }

      let args;
      try {
        args = splitTop(m[2], ',').map(a => (a === '' ? null : parseNumeric(a, false)));
      } catch (e) {
        return null;
      }

      if (args.some(a => a === null)) return null;

      const zero = () => new CSSUnitValue(0, 'px');
      const num = v => (v instanceof CSSUnitValue && v._unit === 'number' ? v : null);

      const one = args.length === 1;
      const two = args.length === 2;

      try {
        switch (name) {
          case 'translate':
            if (!one && !two) return null;
            out.push(new CSSTranslate(args[0], two ? args[1] : zero()));
            break;
          case 'translatex':
            out.push(new CSSTranslate(args[0], zero()));
            break;
          case 'translatey':
            out.push(new CSSTranslate(zero(), args[0]));
            break;
          case 'translatez':
            out.push(new CSSTranslate(zero(), zero(), args[0]));
            break;
          case 'translate3d':
            out.push(new CSSTranslate(args[0], args[1], args[2]));
            break;
          case 'scale':
            out.push(new CSSScale(args[0], two ? args[1] : args[0]));
            break;
          case 'scalex':
            out.push(new CSSScale(args[0], 1));
            break;
          case 'scaley':
            out.push(new CSSScale(1, args[0]));
            break;
          case 'scalez':
            out.push(new CSSScale(1, 1, args[0]));
            break;
          case 'scale3d':
            out.push(new CSSScale(args[0], args[1], args[2]));
            break;
          case 'rotate':
            out.push(new CSSRotate(args[0]));
            break;
          case 'rotatex':
            out.push(new CSSRotate(1, 0, 0, args[0]));
            break;
          case 'rotatey':
            out.push(new CSSRotate(0, 1, 0, args[0]));
            break;
          case 'rotatez':
            out.push(new CSSRotate(0, 0, 1, args[0]));
            break;
          case 'rotate3d':
            out.push(new CSSRotate(args[0], args[1], args[2], args[3]));
            break;
          case 'skew':
            out.push(new CSSSkew(args[0], two ? args[1] : new CSSUnitValue(0, 'deg')));
            break;
          case 'skewx':
            out.push(new CSSSkewX(args[0]));
            break;
          case 'skewy':
            out.push(new CSSSkewY(args[0]));
            break;
          case 'perspective':
            out.push(new CSSPerspective(args[0]));
            break;
          case 'matrix': {
            if (args.length !== 6 || !args.every(num)) return null;
            out.push(new CSSMatrixComponent(new global.DOMMatrix(args.map(a => a._value)), { is2D: true }));
            break;
          }
          case 'matrix3d': {
            if (args.length !== 16 || !args.every(num)) return null;
            out.push(new CSSMatrixComponent(new global.DOMMatrix(args.map(a => a._value)), { is2D: false }));
            break;
          }
          default:
            return null;
        }
      } catch (e) {
        return null;
      }
    }

    return out.length ? new CSSTransformValue(out) : null;
  }

  const isListProp = p => /^(transition|animation)-/.test(p) ||
    (/^(background|mask)-/.test(p) && p !== 'background-color' && p !== 'mask-type') ||
    p === 'will-change' ||
    p === 'box-shadow' ||
    p === 'text-shadow' ||
    /^(scroll|view)-timeline-(name|axis)$/.test(p) ||
    p === 'font-family';

  const engineKnows = p => {
    try {
      return lh.supports('(' + p + ': initial)');
    } catch (e) {
      return false;
    }
  };

  const engineAccepts = (p, v) => {
    try {
      return lh.supports('(' + p + ': ' + v + ')');
    } catch (e) {
      return true;
    }
  };

  const generic = (text) => {
    const v = Object.create(CSSStyleValue.prototype);
    v._css = text;
    return v;
  };

  const imageProps = new Set([
    'background-image',
    'list-style-image',
    'border-image-source',
    'mask-image',
    '-webkit-mask-image',
    'content',
    'shape-outside',
    'cursor'
  ]);

  function reify(prop, text) {
    text = String(text).trim();

    if (prop.startsWith('--')) return unparsed(text);
    if (/\bvar\(/i.test(text)) return unparsed(text);

    if (/^-?[a-zA-Z_][\w-]*$/.test(text)) {
      const kw = text.toLowerCase();
      if (/color$|^(fill|stroke)$/.test(prop) && !/^(currentcolor|initial|inherit|unset|revert|revert-layer|auto|none)$/.test(kw)) {
        return generic(text);
      }

      return new CSSKeywordValue(/^--/.test(text) ? text : kw);
    }

    if (/^[+-]?(\d|\.\d)|^(calc|min|max|clamp|-webkit-calc)\(/i.test(text)) {
      try {
        return parseNumeric(text, true);
      } catch (e) { }
    }

    if (prop === 'transform') {
      const t = parseTransform(text);
      if (t) return t;
    }

    if (imageProps.has(prop)) {
      const m = /^url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)$/i.exec(text);
      if (m) {
        const v = Object.create(CSSImageValue.prototype);
        v._css = 'url(' + quote([m[1], m[2], m[3]].find(x => x !== undefined)) + ')';

        return v;
      }
    }

    if (prop === 'object-position') {
      const parts = text.split(/\s+/);
      if (parts.length === 2) {
        try {
          return new CSSPositionValue(parseNumeric(parts[0], true), parseNumeric(parts[1], true));
        } catch (e) { }
      }
    }

    return generic(text);
  }

  function parseStyleValue(property, text, all, method) {
    const name = propName(property);
    if (name === null) {
      throw new TypeError(`Failed to execute '${method}' on 'CSSStyleValue': Invalid property name`);
    }

    text = String(text).trim();

    if (!name.startsWith('--') && engineKnows(name) && !engineAccepts(name, text)) {
      throw new TypeError(`Failed to execute '${method}' on 'CSSStyleValue': The value provided ('${text}') could not be parsed as a '${name}'.`);
    }

    const parts = !name.startsWith('--') && isListProp(name) ? splitTop(text, ',') : [text];
    const vals = parts.map(p => reify(name, p));

    return all ? vals : vals[0];
  }

  const SM = lh.privateSymbol('source');
  const declSource = (decl) => ({ names: () => Array.from(decl), value: (n) => decl.getPropertyValue(n), decl });

  class StylePropertyMapReadOnly {
    constructor(key, src) {
      if (key !== KEY) throw illegal();
      defProp(this, SM, { value: src });
    }

    _name(p, method) {
      const n = propName(p);
      if (n === null) {
        throw new TypeError(
          `Failed to execute '${method}' on '${this instanceof StylePropertyMap ? 'StylePropertyMap' : 'StylePropertyMapReadOnly'}': Invalid propertyName: ${p}`
        );
      }

      return n;
    }

    get(property) {
      const n = this._name(property, 'get');
      const v = this[SM].value(n);

      if (v === '') return undefined;

      const vals = !n.startsWith('--') && isListProp(n) ? splitTop(v, ',') : [v];

      return reify(n, vals[0]);
    }

    getAll(property) {
      const n = this._name(property, 'getAll');
      const v = this[SM].value(n);

      if (v === '') return [];

      return (!n.startsWith('--') && isListProp(n) ? splitTop(v, ',') : [v]).map(x => reify(n, x));
    }

    has(property) {
      return this[SM].value(this._name(property, 'has')) !== '';
    }

    get size() { return this[SM].names().filter(n => this[SM].value(n) !== '').length; }

    *entries() {
      for (const n of this[SM].names()) {
        const v = this[SM].value(n);

        if (v !== '') yield [n, (!n.startsWith('--') && isListProp(n) ? splitTop(v, ',') : [v]).map(x => reify(n, x))];
      }
    }

    *keys() {
      for (const [n] of this.entries())
        yield n;
    }

    *values() {
      for (const [, v] of this.entries())
        yield v;
    }

    forEach(fn, thisArg) {
      for (const [n, v] of this.entries())
        fn.call(thisArg, v, n, this);
    }

    [Symbol.iterator]() {
      return this.entries();
    }
  }

  class StylePropertyMap extends StylePropertyMapReadOnly {
    _texts(n, values, method) {
      return values.map(v => {
        const t = String(v);
        if (!n.startsWith('--') && engineKnows(n) && !engineAccepts(n, t)) {
          throw new TypeError(`Failed to execute '${method}' on 'StylePropertyMap': Invalid type for property`);
        }

        return t;
      });
    }

    set(property, ...values) {
      const n = this._name(property, 'set');

      if (!values.length) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'set' on 'StylePropertyMap': ",
          "2 arguments required, but only 1 present."
        );
      }

      if (values.length > 1 && (n.startsWith('--') || !isListProp(n))) {
        throw lh.bindingError(TypeError, "Failed to execute 'set' on 'StylePropertyMap': ", "Invalid type for property");
      }

      this[SM].decl.setProperty(n, this._texts(n, values, 'set').join(', '));
    }

    append(property, ...values) {
      const n = this._name(property, 'append');

      if (n.startsWith('--') || !isListProp(n)) {
        throw lh.bindingError(
          TypeError,
          "Failed to execute 'append' on 'StylePropertyMap': ",
          "Property does not support multiple values"
        );
      }

      const old = this[SM].decl.getPropertyValue(n);
      const add = this._texts(n, values, 'append').join(', ');

      if (add) this[SM].decl.setProperty(n, old ? old + ', ' + add : add);
    }

    delete(property) {
      this[SM].decl.removeProperty(this._name(property, 'delete'));
    }

    clear() {
      this[SM].decl.cssText = '';
    }
  }

  const Element = global.Element;

  defGetter(Element.prototype, 'attributeStyleMap', function () {
    return this._attrStyleMap || (this._attrStyleMap = new StylePropertyMap(KEY, declSource(lh.inlineStyleOf(this))));
  });

  defValue(Element.prototype, 'computedStyleMap', function computedStyleMap() {
    const el = this;

    const value = (n) => {
      // The computed value of a calc-size() is kept as such, while getComputedStyle gives the used size.
      const st = lh.inlineStyleOf(el);
      const inline = st ? st.getPropertyValue(n) : '';

      if (/^calc-size\(/i.test(inline)) {
        return lh.cssom.canonicalCalcSize(inline, parseFloat(global.getComputedStyle(el).fontSize) || 16);
      }

      return lh.calcSizeText(el, n) || global.getComputedStyle(el).getPropertyValue(n);
    };

    return new StylePropertyMapReadOnly(KEY, { names: () => COMPUTED_PROPS, value });
  });

  const CSS = global.CSS;

  for (const [u] of UNITS) {
    const name = u === 'q' ? 'Q' : u === 'hz' ? 'Hz' : u === 'khz' ? 'kHz' : u;

    defProp(CSS, name, {
      value: {
        [name](v) {
          return new CSSUnitValue(v, u);
        }
      }[name],
      writable: true,
      configurable: true,
      enumerable: true
    });
  }

  // wrappers are cached per element, so the same animation gives the same object
  const Animation = lh.cssom.Animation;
  const DIRECTIONS = ['normal', 'reverse', 'alternate', 'alternate-reverse'];
  const FILLS = ['none', 'forwards', 'backwards', 'both'];

  // element_animations::script_action
  const CANCEL = 0;
  const FINISH = 1;
  const SEEK = 2;
  const PAUSE = 3;
  const PLAY = 4;

  const isTransition = (a) => a instanceof CSSTransition;

  function cssControl(a, action, value) {
    lh.cssAnimationControl(a.effect.target, a._name, isTransition(a), action, value || 0, a.effect.pseudoElement);
  }

  function cssPlay(a) {
    if (a.playState === 'running' || a.playState === 'idle') return;
    if (a.playState === 'finished') cssControl(a, SEEK, 0);
    cssControl(a, PLAY);
    a.playState = 'running';
  }

  function cssPause(a) {
    if (a.playState === 'paused' || a.playState === 'idle') return;
    a._time = a.currentTime;
    cssControl(a, PAUSE);
    a.startTime = null;
    a.playState = 'paused';
  }

  function cssSeek(a, value) {
    if (value === null) return;
    a._time = Number(value);
    cssControl(a, SEEK, a._time);

    // known again with the next frame
    if (a.playState !== 'running') return;
    a._sought = a.timeline ? a.timeline.currentTime : null;
    a.startTime = null;
  }

  // that of a running one is asked for each time
  function cssTime(a) {
    if (a.playState === 'running') cssAnimationsOf(a.effect.target, a.effect.pseudoElement || '');
    return a._time;
  }

  function cssCancel(a, transition) {
    if (a.playState === 'idle') return;

    cssControl(a, CANCEL);

    a.playState = 'idle';
    a.startTime = null;
    a._time = null;

    if (a._reject) {
      a._reject(new DOMException('The animation was cancelled', 'AbortError'));
      a._reject = a._resolve = null;
    }

    const event = new global.AnimationPlaybackEvent('cancel', {
      currentTime: null,
      timelineTime: a.timeline ? a.timeline.currentTime : null
    });

    Promise.resolve().then(() => { lh.dispatch(a, event); });
  }

  function cssFinish(a, transition) {
    if (a.effect._timing.iterations === Infinity && !transition) {
      throw new DOMException('Cannot finish an infinite animation', 'InvalidStateError');
    }

    cssControl(a, FINISH);
    cssFinished(a);
    a._sought = undefined;
    if (a.timeline) a.startTime = a.timeline.currentTime - a._time;
  }

  const cssEndTime = (a) => {
    const t = a.effect._timing;
    return t.delay + (t.duration ? t.duration * t.iterations : 0);
  };

  // it ended: the promise and the event, once per run
  function cssFinished(a) {
    a.playState = 'finished';
    a._time = cssEndTime(a);

    if (!a._resolve) return;

    a._resolve(a);
    a._resolve = a._reject = null;

    const event = new global.AnimationPlaybackEvent('finish', {
      currentTime: a._time,
      timelineTime: a.timeline ? a.timeline.currentTime : null
    });

    Promise.resolve().then(() => { lh.dispatch(a, event); });
  }

  // it is gone from the element: it ran to its end, or was taken away before
  function cssGone(a, now) {
    if (!a._resolve) return;

    if (a.startTime !== null && now - a.startTime >= cssEndTime(a)) {
      cssFinished(a);
      return;
    }

    a.playState = 'idle';
    a.startTime = null;
    a._time = null;

    a._reject(new DOMException('The animation was cancelled', 'AbortError'));
    a._resolve = a._reject = null;

    const event = new global.AnimationPlaybackEvent('cancel', {
      currentTime: null,
      timelineTime: a.timeline ? a.timeline.currentTime : null
    });

    Promise.resolve().then(() => { lh.dispatch(a, event); });
  }

  // The engine tells the end of an animation only with its event, sent when somebody listens: an element whose
  // animations a script holds listens until they end.
  function cssWatch(el, pseudo, cache, transition) {
    const type = transition ? 'transitionend' : 'animationend';
    const kind = transition ? 't:' : 'a:';
    const flag = transition ? 'watchingT' : 'watchingA';

    if (cache[flag]) return;

    cache[flag] = true;

    const ended = (e) => {
      if (e.target !== el || e.pseudoElement !== pseudo || !e.isTrusted) return;

      const a = cache.get(kind + (transition ? e.propertyName : e.animationName));
      if (a) cssFinished(a);

      for (const [k, other] of cache)
        if (k.startsWith(kind) && other._resolve) return;

      lh.unlisten(el, type, ended, true);
      cache[flag] = false;
    };

    // capturing: a listener of the page can't stop it
    lh.listen(el, type, ended, true);
  }

  class CSSAnimation extends Animation {
    constructor() {
      throw illegal();
    }

    get animationName() { return this._name; }

    play() {
      cssPlay(this);
    }

    pause() {
      cssPause(this);
    }

    cancel() {
      cssCancel(this, false);
    }

    finish() {
      cssFinish(this, false);
    }

    reverse() { }
    commitStyles() { }
  }

  class CSSTransition extends Animation {
    constructor() {
      throw illegal();
    }

    get transitionProperty() { return this._name; }

    play() {
      cssPlay(this);
    }

    pause() {
      cssPause(this);
    }

    cancel() {
      cssCancel(this, true);
    }

    finish() {
      cssFinish(this, true);
    }

    reverse() { }
    commitStyles() { }
  }

  function transitionFrames(el, name, pseudo) {
    const ends = lh.cssTransitionEnds(el, name, pseudo || null);
    if (!ends) return [];

    const style = global.getComputedStyle(el, pseudo || null);
    const names = style.transitionProperty.split(', ');
    const easings = style.transitionTimingFunction.split(/, (?![^(]*\))/);
    const at = Math.max(0, names.lastIndexOf(name), names.lastIndexOf('all'));
    const key = name.startsWith('--') ? name : lh.cssom.camel(name);

    return ends.map((value, i) => ({
      offset: i,
      easing: easings[at % easings.length],
      composite: 'auto',
      [key]: value,
      computedOffset: i
    }));
  }

  function keyframesOf(name) {
    try {
      for (const sheet of document.styleSheets) {
        let rules;
        try {
          rules = sheet.cssRules;
        } catch (e) {
          continue;
        }

        const found = findKeyframes(rules, name);
        if (found) return found;
      }
    } catch (e) { }

    return null;
  }

  function findKeyframes(rules, name) {
    let found = null;

    for (const r of rules) {
      if (r instanceof CSSKeyframesRule && r.name === name) found = r;
      else if (r instanceof CSSGroupingRule) found = findKeyframes(r.cssRules, name) || found;
    }

    return found;
  }

  function newFinished(a) {
    a.finished = new Promise((res, rej) => {
      a._resolve = res;
      a._reject = rej;
    });

    a.finished.catch(() => { });
  }

  // pseudo: '' for the element's own
  function cssAnimationsOf(el, pseudo) {
    if (!lh.cssAnimations) return [];

    const raw = lh.cssAnimations(el, pseudo);
    const now = raw[0];
    const caches = el._cssAnimCache || (raw.length > 1 ? el._cssAnimCache = {} : null);
    if (!caches || (raw.length === 1 && !caches[pseudo])) return [];

    const cache = caches[pseudo] || (caches[pseudo] = new Map());
    const out = [];
    const seen = new Set();

    for (let i = 1; i + 9 < raw.length; i += 10) {
      const transition = raw[i];
      const name = raw[i + 1];
      const start = raw[i + 2];

      if (!transition && !name) continue;

      const key = (transition ? 't:' : 'a:') + name;
      let a = cache.get(key);

      if (!a) {
        a = Object.create((transition ? CSSTransition : CSSAnimation).prototype);

        for (const k of [
          'id',
          'timeline',
          'playbackRate',
          'pending',
          'replaceState',
          'finished',
          'ready',
          'effect',
          'startTime',
          'playState'
        ])
          Object.defineProperty(a, k, { writable: true, configurable: true, enumerable: true, value: undefined });

        const made = a;
        Object.defineProperty(a, 'currentTime', {
          get() { return cssTime(made); },
          set(value) { cssSeek(made, value); },
          configurable: true,
          enumerable: true
        });

        a._name = name;
        a.id = '';
        a.timeline = global.document.timeline || null;
        lh.ro(a, 'playbackRate').playbackRate = 1;
        a.onfinish = null;
        a.oncancel = null;
        a.onremove = null;
        a.pending = false;
        a.replaceState = 'active';

        newFinished(a);
        a.ready = Promise.resolve(a);

        const timing = { duration: 0, delay: 0, endDelay: 0, iterations: 1, direction: 'normal', fill: 'none', easing: 'ease' };

        a.effect = {
          target: el,
          pseudoElement: pseudo || null,
          _timing: timing,
          getTiming() { return Object.assign({}, timing); },
          getComputedTiming() {
            const active = timing.duration * (timing.iterations === Infinity ? 1 : timing.iterations);
            const local = made.currentTime;

            let progress = null;
            let iteration = null;

            if (local !== null && timing.duration > 0) {
              const t = Math.max(0, local - timing.delay);
              if (local >= timing.delay && (timing.iterations === Infinity || t < active)) {
                iteration = Math.floor(t / timing.duration);
                progress = (t % timing.duration) / timing.duration;
              }
            }

            return Object.assign({}, timing, {
              activeDuration: active,
              endTime: timing.delay + active + timing.endDelay,
              localTime: local,
              progress,
              currentIteration: iteration
            });
          },
          getKeyframes() {
            if (transition) return transitionFrames(el, name, pseudo);

            const rule = keyframesOf(name);
            if (!rule) return [];

            const frames = [];
            for (const k of rule.cssRules) {
              for (const key of k.keyText.split(',')) {
                const f = { offset: parseFloat(key) / 100, easing: 'ease', composite: 'auto' };
                const st = k.style;

                for (let j = 0; j < st.length; j++) {
                  const p = st.item(j);
                  f[lh.cssom.camel(p)] = st.getPropertyValue(p);
                }

                frames.push(f);
              }
            }

            return frames.sort((x, y) => x.offset - y.offset);
          },
          updateTiming() { },
          setKeyframes() { },
        };

        cache.set(key, a);
      }

      seen.add(key);

      const t = a.effect._timing;
      t.duration = raw[i + 3];
      t.delay = raw[i + 4];
      t.iterations = raw[i + 5] === Infinity || raw[i + 5] > 1e300 ? Infinity : raw[i + 5];
      t.direction = DIRECTIONS[raw[i + 6]] || 'normal';
      t.fill = FILLS[raw[i + 7]] || 'none';

      const paused = raw[i + 8];
      const finished = raw[i + 9];

      // NaN: not started yet; negative after finish() on a young page
      if (a._sought !== undefined && a._sought !== (a.timeline ? a.timeline.currentTime : null)) a._sought = undefined;
      a.startTime = Number.isNaN(start) || paused || a._sought !== undefined ? null : start;
      a._time = Number.isNaN(start) ? 0 : now - start;
      a.playState = finished ? 'finished' : paused ? 'paused' : 'running';

      if (finished) cssFinished(a);
      // restarted after it finished or was cancelled: the settled promise can't report the new run
      else if (!a._resolve) newFinished(a);
      if (!finished) cssWatch(el, pseudo, cache, transition);

      if (!finished || t.fill === 'forwards' || t.fill === 'both') out.push(a);
    }

    for (const [k, a] of [...cache]) {
      if (!seen.has(k)) {
        cache.delete(k);
        cssGone(a, now);
      }
    }

    return out;
  }

  // composite order: all transitions, then all animations; for each element its own, then its ::before and ::after
  function cssAnimationsIn(els, pseudos) {
    const list = [];
    for (const el of els)
      for (const pseudo of pseudos)
        list.push(...cssAnimationsOf(el, pseudo));

    return list.filter(a => a instanceof CSSTransition).concat(list.filter(a => a instanceof CSSAnimation));
  }

  const withPseudos = ['', '::before', '::after'];

  const elementAnimations = Element.prototype.getAnimations;

  defValue(Element.prototype, 'getAnimations', function getAnimations(options) {
    if (!options || !options.subtree) return cssAnimationsIn([this], ['']).concat(elementAnimations.call(this));

    return cssAnimationsIn([this, ...this.querySelectorAll('*')], withPseudos)
      .concat(elementAnimations.call(this, { subtree: true }));
  });

  const docProto = global.Document.prototype;
  const documentAnimations = docProto.getAnimations;

  defValue(docProto, 'getAnimations', function getAnimations() {
    const scripted = documentAnimations.call(this);
    if (!lh.cssAnimations) return scripted;

    // an element that was removed keeps its animations while a script holds it
    const els = [...new Set(lh.cssAnimations())].filter(el => lh.connected(el));

    if (els.length > 1) els.sort((a, b) => (a === b ? 0 : a.compareDocumentPosition(b) & 4 ? -1 : 1));

    return cssAnimationsIn(els, withPseudos).concat(scripted);
  });

  const ifaces = {
    CSSPositionTryDescriptors, CSSRule, CSSRuleList, CSSStyleRule, CSSGroupingRule, CSSConditionRule, CSSMediaRule, CSSSupportsRule,
      CSSContainerRule, CSSLayerBlockRule, CSSLayerStatementRule, CSSScopeRule, CSSStartingStyleRule, CSSPageRule, CSSMarginRule,
      CSSNestedDeclarations, CSSFontFaceRule, CSSPositionTryRule, CSSPropertyRule, CSSCounterStyleRule, CSSFontPaletteValuesRule,
      CSSViewTransitionRule, CSSFontFeatureValuesRule, CSSImportRule, CSSNamespaceRule, CSSKeyframesRule, CSSKeyframeRule, MediaList,
      StyleSheet, CSSStyleValue, CSSNumericValue, CSSUnitValue, CSSNumericArray, CSSMathValue, CSSMathSum, CSSMathProduct, CSSMathMin,
      CSSMathMax, CSSMathClamp, CSSMathNegate, CSSMathInvert, CSSKeywordValue, CSSImageValue, CSSPositionValue, CSSUnparsedValue,
      CSSVariableReferenceValue, CSSTransformComponent, CSSTranslate, CSSRotate, CSSScale, CSSSkew, CSSSkewX, CSSSkewY, CSSPerspective,
      CSSMatrixComponent, CSSTransformValue, StylePropertyMapReadOnly, StylePropertyMap, CSSAnimation, CSSTransition
  };

  for (const [name, cls] of Object.entries(ifaces)) {
    defProp(cls.prototype, Symbol.toStringTag, { value: name, configurable: true });
    defProp(global, name, { value: cls, writable: true, configurable: true });
  }
})(globalThis);
