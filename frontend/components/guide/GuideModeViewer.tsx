import React, { useState, useCallback, useMemo } from 'react';
import {
  View,
  Image,
  Text,
  StyleSheet,
  LayoutChangeEvent,
  Pressable,
} from 'react-native';
import { X, ArrowLeft, ArrowRight } from 'lucide-react-native';
import { ComponentLabel } from './ComponentLabel';
import type { GuideModeResult } from '../../src/types';
import { router } from 'expo-router';

interface Props {
  result: GuideModeResult;
}

/**
 * Computes the actual rendered image rect when resizeMode="contain" is used.
 */
function computeContainRect(
  containerW: number,
  containerH: number,
  imageW: number,
  imageH: number,
) {
  if (containerW <= 0 || containerH <= 0 || imageW <= 0 || imageH <= 0) {
    return { imgLeft: 0, imgTop: 0, imgWidth: containerW, imgHeight: containerH };
  }
  const scaleX = containerW / imageW;
  const scaleY = containerH / imageH;
  const scale  = Math.min(scaleX, scaleY);

  const imgWidth  = imageW * scale;
  const imgHeight = imageH * scale;
  const imgLeft   = (containerW - imgWidth)  / 2;
  const imgTop    = (containerH - imgHeight) / 2;

  return { imgLeft, imgTop, imgWidth, imgHeight };
}

export function GuideModeViewer({ result }: Props) {
  // Start with the first component selected by default (matches Explain Mode behavior)
  const [selectedPartIndex, setSelectedPartIndex] = useState<number>(0);

  // Dimensions of the View that renders the image (set by onLayout)
  const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });

  const onContainerLayout = useCallback((e: LayoutChangeEvent) => {
    const { width, height } = e.nativeEvent.layout;
    setContainerSize({ width, height });
  }, []);

  // Actual pixel dimensions of the image the VLM processed
  const nativeWidth  = result.image_width  || 768;
  const nativeHeight = result.image_height || 768;

  // Compute the letterboxed rect
  const imageRect = useMemo(
    () => computeContainRect(containerSize.width, containerSize.height, nativeWidth, nativeHeight),
    [containerSize, nativeWidth, nativeHeight],
  );

  // ── Collision Resolution Algorithm ────────────────────────────────────────
  // Resolves overlap between label pills by vertically stacking adjacent labels.
  const resolvedLabels = useMemo(() => {
    if (containerSize.width <= 0 || imageRect.imgWidth <= 0) return [];

    const scaleX = imageRect.imgWidth  / nativeWidth;
    const scaleY = imageRect.imgHeight / nativeHeight;

    const W = 138; // fixed pill width
    const H = 32;  // fixed pill height

    // Calculate initial raw coordinates for each label (top-centered above bbox)
    const initialRects = result.parts.map(part => {
      const [bx1, by1, bx2, by2] = part.bbox;
      const centerX = imageRect.imgLeft + ((bx1 + bx2) / 2) * scaleX;
      const bboxTop = imageRect.imgTop + by1 * scaleY;

      return {
        left: centerX - W / 2,
        top:  bboxTop - H - 8,
      };
    });

    const resolved = initialRects.map(r => ({ ...r }));

    // Sort indices by vertical position so we push labels top-to-bottom
    const sortedIndices = resolved
      .map((_, idx) => idx)
      .sort((a, b) => resolved[a].top - resolved[b].top);

    // Iterative vertical overlap pushing (maximum 10 iterations)
    for (let iter = 0; iter < 10; iter++) {
      let changed = false;
      for (let i = 0; i < sortedIndices.length; i++) {
        const idxA = sortedIndices[i];
        for (let j = i + 1; j < sortedIndices.length; j++) {
          const idxB = sortedIndices[j];
          const a = resolved[idxA];
          const b = resolved[idxB];

          // Check overlap with 10px horizontal and 8px vertical safety padding
          const xOverlap = Math.max(0, W + 10 - Math.abs((a.left + W / 2) - (b.left + W / 2)));
          const yOverlap = Math.max(0, H + 8 - Math.abs(a.top - b.top));

          if (xOverlap > 0 && yOverlap > 0) {
            // Push lower item (b) down by yOverlap amount
            b.top += yOverlap;
            changed = true;
          }
        }
      }
      if (!changed) break;
    }

    // Clamp coordinates to stay within the image container borders safely
    return resolved.map(r => ({
      left: Math.min(Math.max(r.left, 6), containerSize.width - W - 6),
      top:  Math.min(Math.max(r.top, 6), containerSize.height - H - 6),
    }));
  }, [containerSize, imageRect, result.parts, nativeWidth, nativeHeight]);

  const vlmBadgeColor =
    result.vlm_used === 'mistral' ? '#22c55e' :
    result.vlm_used === 'groq'   ? '#fb923c' : '#a855f7';

  // Get details of the selected part
  const selectedPart = result.parts[selectedPartIndex] || null;

  const handlePrev = () => {
    if (result.parts.length === 0) return;
    setSelectedPartIndex(prev => (prev - 1 + result.parts.length) % result.parts.length);
  };

  const handleNext = () => {
    if (result.parts.length === 0) return;
    setSelectedPartIndex(prev => (prev + 1) % result.parts.length);
  };

  return (
    <View style={styles.root}>
      {/* ── Top info bar ─────────────────────────────────────── */}
      <View style={styles.topBar}>
        <Text style={styles.equipmentName} numberOfLines={1}>
          {result.equipment}
        </Text>
        <View style={[styles.vlmBadge, { borderColor: vlmBadgeColor }]}>
          <View style={[styles.vlmDot, { backgroundColor: vlmBadgeColor }]} />
          <Text style={[styles.vlmText, { color: vlmBadgeColor }]}>
            {result.vlm_used === 'mistral' ? 'Mistral Vision' :
             result.vlm_used === 'groq'   ? 'Groq Vision'    : 'Qwen Vision'}
          </Text>
        </View>
      </View>

      {/* ── Image + Overlaid Labels ─────────────────────────── */}
      <View style={styles.imageContainer} onLayout={onContainerLayout}>
        <View style={styles.ambientGlow} />

        <Image
          source={{ uri: `data:image/png;base64,${result.transparent_png_b64}` }}
          style={StyleSheet.absoluteFill}
          resizeMode="contain"
        />

        {containerSize.width > 0 && imageRect.imgWidth > 0 &&
          result.parts.map((part, i) => {
            const pos = resolvedLabels[i];
            if (!pos) return null;
            return (
              <ComponentLabel
                key={`${part.name}-${i}`}
                part={part}
                index={i}
                pillLeft={pos.left}
                pillTop={pos.top}
                isSelected={selectedPartIndex === i}
                onPress={() => setSelectedPartIndex(i)}
              />
            );
          })
        }
      </View>

      {/* ── Docked Bottom Sheet (Identical Layout to Explain Mode) ── */}
      <View style={styles.dockedSheet}>
        <View style={styles.sheetHandle} />

        {selectedPart && (
          <View style={styles.sheetContent}>
            {/* Header: Title and Counter */}
            <View style={styles.detailsHeader}>
              <Text style={styles.detailsPartTitle}>{selectedPart.name}</Text>
              <Text style={styles.indexIndicator}>
                {selectedPartIndex + 1} / {result.parts.length}
              </Text>
            </View>

            {/* Description */}
            <Text style={styles.detailsDesc}>
              {selectedPart.description || 'No description details available.'}
            </Text>

            <View style={styles.statusDivider} />

            {/* Footer: Operational Status Badge and Arrows */}
            <View style={styles.detailsFooter}>
              <View style={styles.statusBadge}>
                <View style={[styles.statusDot, { backgroundColor: '#10B981' }]} />
                <Text style={styles.statusText}>Current Status: Operational</Text>
              </View>

              <View style={styles.arrowControls}>
                <Pressable onPress={handlePrev} style={styles.controlArrowBtn}>
                  <ArrowLeft color="#fff" size={16} />
                </Pressable>
                <Pressable onPress={handleNext} style={styles.controlArrowBtn}>
                  <ArrowRight color="#fff" size={16} />
                </Pressable>
              </View>
            </View>
          </View>
        )}

        {/* Action Button Row */}
        <View style={styles.buttonRow}>
          <Pressable
            onPress={() => router.back()}
            style={styles.btnSecondary}
          >
            <Text style={styles.btnSecondaryText}>That's not correct (Re-scan)</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex:            1,
    backgroundColor: '#080d1a',
  },

  // ── Top bar ─────────────────────────────────────────────────
  topBar: {
    flexDirection:    'row',
    alignItems:       'center',
    justifyContent:   'space-between',
    paddingHorizontal: 16,
    paddingVertical:   10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.07)',
  },
  equipmentName: {
    flex:          1,
    color:         '#fff',
    fontSize:      15,
    fontWeight:    '600',
    letterSpacing: 0.2,
    marginRight:   10,
  },
  vlmBadge: {
    flexDirection:    'row',
    alignItems:       'center',
    borderWidth:      1,
    borderRadius:     20,
    paddingHorizontal: 10,
    paddingVertical:   4,
    gap:              5,
    backgroundColor:  'rgba(8,13,26,0.7)',
  },
  vlmDot: {
    width:        6,
    height:       6,
    borderRadius: 3,
  },
  vlmText: {
    fontSize:      11,
    fontWeight:    '600',
    letterSpacing: 0.3,
  },

  // ── Image area ───────────────────────────────────────────────
  imageContainer: {
    flex:           1,
    position:       'relative',
    backgroundColor: '#080d1a',
  },
  ambientGlow: {
    position:        'absolute',
    alignSelf:       'center',
    top:             '25%',
    width:           280,
    height:          280,
    borderRadius:    140,
    backgroundColor: 'rgba(16, 185, 129, 0.05)',
  },

  // ── Docked Bottom Sheet ──────────────────────────────────────
  dockedSheet: {
    backgroundColor: 'rgba(10, 16, 30, 0.97)',
    borderTopWidth:  1.2,
    borderTopColor:  'rgba(255, 255, 255, 0.09)',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingTop:      8,
    paddingBottom:   24,
    paddingHorizontal: 16,
    minHeight:       230,
  },
  sheetHandle: {
    width:           36,
    height:          4,
    borderRadius:    2,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignSelf:       'center',
    marginBottom:    14,
  },
  sheetContent: {
    gap:             10,
  },
  detailsHeader: {
    flexDirection:   'row',
    justifyContent:  'space-between',
    alignItems:      'center',
  },
  detailsPartTitle: {
    color:           '#fff',
    fontSize:        18,
    fontWeight:      '800',
    letterSpacing:   0.3,
  },
  indexIndicator: {
    color:           'rgba(255, 255, 255, 0.4)',
    fontSize:        13,
    fontWeight:      '600',
  },
  detailsDesc: {
    color:           'rgba(255, 255, 255, 0.72)',
    fontSize:        14,
    lineHeight:      20,
    letterSpacing:   0.15,
    minHeight:       40,
  },
  statusDivider: {
    height:          1,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    marginVertical:  4,
  },
  detailsFooter: {
    flexDirection:   'row',
    justifyContent:  'space-between',
    alignItems:      'center',
  },
  statusBadge: {
    flexDirection:   'row',
    alignItems:      'center',
    gap:             6,
  },
  statusDot: {
    width:           7,
    height:          7,
    borderRadius:    3.5,
  },
  statusText: {
    color:           'rgba(255, 255, 255, 0.85)',
    fontSize:        13,
    fontWeight:      '600',
  },
  arrowControls: {
    flexDirection:   'row',
    gap:             8,
  },
  controlArrowBtn: {
    width:           36,
    height:          36,
    borderRadius:    18,
    backgroundColor: 'rgba(255, 255, 255, 0.08)',
    borderWidth:     1,
    borderColor:     'rgba(255, 255, 255, 0.1)',
    alignItems:      'center',
    justifyContent:  'center',
  },
  buttonRow: {
    marginTop:       16,
    flexDirection:   'row',
  },
  btnSecondary: {
    flex:            1,
    height:          46,
    borderRadius:    12,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderWidth:     1,
    borderColor:     'rgba(255, 255, 255, 0.1)',
    alignItems:      'center',
    justifyContent:  'center',
  },
  btnSecondaryText: {
    color:           '#fff',
    fontSize:        14,
    fontWeight:      '700',
  },

  // ── Bottom hint ──────────────────────────────────────────────
  hintBar: {
    flexDirection:  'row',
    alignItems:     'center',
    justifyContent: 'center',
    paddingVertical: 12,
    gap:             7,
    borderTopWidth:  StyleSheet.hairlineWidth,
    borderTopColor:  'rgba(255,255,255,0.07)',
    backgroundColor: '#080d1a',
  },
  hintDot: {
    width:        5,
    height:       5,
    borderRadius: 2.5,
    backgroundColor: '#10B981',
    opacity:      0.7,
  },
  hintText: {
    color:         'rgba(255,255,255,0.4)',
    fontSize:      12,
    letterSpacing: 0.2,
  },
});
