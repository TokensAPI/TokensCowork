/**
 * The Element Plus components the console uses, each with its own stylesheet: imported on demand
 * from here (never the whole library), so a page's chunk carries only what it draws. A component
 * not listed here is not part of the console yet: add it here, with its style, before using it.
 * The colours and sizes come from the console's tokens (styles/element.css).
 */
import 'element-plus/es/components/button/style/css'
import 'element-plus/es/components/dialog/style/css'
import 'element-plus/es/components/table/style/css'
import 'element-plus/es/components/table-column/style/css'
import 'element-plus/es/components/pagination/style/css'
import 'element-plus/es/components/tabs/style/css'
import 'element-plus/es/components/tab-pane/style/css'
import 'element-plus/es/components/input/style/css'
import 'element-plus/es/components/input-number/style/css'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/option/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/radio/style/css'
import 'element-plus/es/components/radio-group/style/css'
import 'element-plus/es/components/switch/style/css'
import 'element-plus/es/components/slider/style/css'
import 'element-plus/es/components/dropdown/style/css'
import 'element-plus/es/components/dropdown-menu/style/css'
import 'element-plus/es/components/dropdown-item/style/css'
import 'element-plus/es/components/form/style/css'
import 'element-plus/es/components/form-item/style/css'
import 'element-plus/es/components/date-picker/style/css'

export {
  ElButton, ElDialog, ElTable, ElTableColumn, ElPagination, ElTabs, ElTabPane, ElInput, ElInputNumber, ElSelect, ElOption, ElCheckbox,
  ElRadio, ElRadioGroup, ElSwitch, ElSlider, ElDropdown, ElDropdownMenu, ElDropdownItem, ElForm, ElFormItem, ElDatePicker,
} from 'element-plus'

// The plugin page's table / cards switch.
import 'element-plus/es/components/button-group/style/css'
export { ElButtonGroup } from 'element-plus'
