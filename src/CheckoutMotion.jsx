import { useEffect, useState } from "react";

const colors = ["#3867f5", "#24a46a", "#f2b84b", "#e96d88", "#7b62d9"];
const pieces = Array.from({ length: 22 }, (_, index) => {
  const angle = (Math.PI * 2 * index) / 22;
  const distance = 34 + ((index * 17) % 34);
  return {
    x: `${Math.cos(angle) * distance}px`,
    y: `${Math.sin(angle) * distance}px`,
    spin: `${120 + ((index * 43) % 260)}deg`,
    color: colors[index % colors.length],
    delay: `${(index % 5) * 18}ms`,
  };
});

export default function ConfettiBurst() {
  const [visible, setVisible] = useState(true);

  useEffect(() => {
    const timeoutId = window.setTimeout(() => setVisible(false), 1500);
    return () => window.clearTimeout(timeoutId);
  }, []);

  if (!visible) return null;

  return (
    <span className="checkout-confetti" aria-hidden="true">
      {pieces.map((piece, index) => (
        <i
          key={index}
          style={{
            "--confetti-x": piece.x,
            "--confetti-y": piece.y,
            "--confetti-spin": piece.spin,
            "--confetti-color": piece.color,
            "--confetti-delay": piece.delay,
          }}
        />
      ))}
    </span>
  );
}
