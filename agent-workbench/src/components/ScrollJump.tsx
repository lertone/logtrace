import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

/**
 * Floating jump buttons for the main scroll panel. They only appear when the
 * panel actually overflows, and sit slightly above / below the vertical centre
 * so they never cover the primary content.
 */
export function ScrollJump() {
  const [show, setShow] = useState(false);

  useEffect(() => {
    const el = () => document.querySelector<HTMLElement>(".content");
    const update = () => {
      const node = el();
      if (!node) {
        setShow(false);
        return;
      }
      setShow(node.scrollHeight > node.clientHeight + 40);
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    const timer = window.setInterval(update, 800);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      window.clearInterval(timer);
    };
  }, []);

  const jump = (to: "top" | "bottom") => {
    const node = document.querySelector<HTMLElement>(".content");
    if (!node) return;
    node.scrollTo({
      top: to === "top" ? 0 : node.scrollHeight,
      behavior: "smooth",
    });
  };

  if (!show) return null;

  return (
    <div className="scroll-jump" aria-hidden={false}>
      <button
        className="scroll-jump-btn up"
        title="回到顶部"
        onClick={() => jump("top")}
      >
        <ChevronUp size={16} />
      </button>
      <button
        className="scroll-jump-btn down"
        title="跳到底部"
        onClick={() => jump("bottom")}
      >
        <ChevronDown size={16} />
      </button>
    </div>
  );
}
