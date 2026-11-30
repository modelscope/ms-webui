import * as React from "react"
import { cn } from "cn"

/*
 * forwardRef 是必须的（React 18 函数组件收不到 ref）：SearchSelect 把输入框
 * ref 传进来取 getBoundingClientRect 定位 Portal 弹层，ref 断了下拉面板永不
 * 渲染。React 19 起函数组件可直接收 ref，届时可去包壳直写。
 */
const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-md border border-input bg-card px-3 py-1 text-base shadow-none hover:border-ring/40 transition-[color,background-color,border-color,box-shadow] duration-[140ms] outline-none selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 md:text-sm dark:bg-input/30",
        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
        "aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40",
        className
      )}
      {...props}
    />
  )
)
Input.displayName = "Input"

export { Input }
