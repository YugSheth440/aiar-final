import React, { useEffect } from 'react';
import { Text, StyleSheet, Pressable } from 'react-native';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withRepeat,
  withSequence,
  withTiming,
  FadeInDown,
} from 'react-native-reanimated';
import type { GuidePart } from '../../src/types';

interface Props {
  part: GuidePart;
  index: number;
  pillLeft: number;
  pillTop: number;
  isSelected: boolean;
  onPress: () => void;
}

/**
 * Floating label pill that matches the premium Emerald Green theme.
 * Highlighting toggles when selected.
 */
export function ComponentLabel({
  part,
  index,
  pillLeft,
  pillTop,
  isSelected,
  onPress,
}: Props) {
  const themeGreen = '#10B981';

  // Pulsing dot animation
  const dotOpacity = useSharedValue(1);
  useEffect(() => {
    dotOpacity.value = withRepeat(
      withSequence(
        withTiming(0.3, { duration: 800 }),
        withTiming(1.0, { duration: 800 }),
      ),
      -1,
      false,
    );
  }, []);
  const dotStyle = useAnimatedStyle(() => ({
    opacity: dotOpacity.value,
    transform: [{ scale: isSelected ? 1.2 : 1.0 }],
  }));

  const pillBorderColor = isSelected ? themeGreen : 'rgba(16, 185, 129, 0.3)';
  const pillShadowColor = isSelected ? themeGreen : 'rgba(0, 0, 0, 0.5)';
  const pillBgColor = isSelected ? 'rgba(16, 185, 129, 0.14)' : 'rgba(8, 13, 26, 0.7)';

  return (
    <Animated.View
      entering={FadeInDown.delay(index * 100).duration(350).springify()}
      style={[
        styles.pill,
        {
          left:            pillLeft,
          top:             pillTop,
          borderColor:     pillBorderColor,
          shadowColor:     pillShadowColor,
          backgroundColor: pillBgColor,
          borderWidth:     isSelected ? 1.6 : 1.0,
          opacity:         isSelected ? 1.0 : 0.22,
        },
      ]}
    >
      <Pressable
        onPress={onPress}
        style={styles.pressable}
        android_ripple={{ color: 'rgba(16, 185, 129, 0.2)', borderless: true }}
      >
        <Animated.View style={[styles.dot, { backgroundColor: themeGreen }, dotStyle]} />
        <Text
          style={[
            styles.label,
            {
              color:   isSelected ? '#fff' : 'rgba(255, 255, 255, 0.85)',
              fontWeight: isSelected ? '800' : '600',
            },
          ]}
          numberOfLines={1}
        >
          {part.name}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  pill: {
    position:        'absolute',
    borderRadius:    20,
    width:           138, // fixed width to align with collision box
    height:          32,  // adjusted height for comfortable press target
    // Premium neon glow when selected
    shadowOffset:    { width: 0, height: 0 },
    shadowOpacity:   0.8,
    shadowRadius:    6,
    elevation:       6,
  },
  pressable: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 6,
    borderRadius: 20,
  },
  dot: {
    width:        6,
    height:       6,
    borderRadius: 3,
  },
  label: {
    fontSize:       11,
    letterSpacing:  0.2,
    flex:           1,
  },
});
