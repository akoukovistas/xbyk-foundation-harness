using Kentico.PageBuilder.Web.Mvc;
using Acme.Web.Components.Widgets;

// [assembly: RegisterWidget("Acme.Widgets.Commented", typeof(HeroViewComponent), "Commented out")]
[assembly: RegisterWidget(HeroViewComponent.IDENTIFIER,
    typeof(HeroViewComponent),
    "Hero banner",
    typeof(HeroWidgetProperties),
    Description = "A full-width banner, \"with\" a heading", IconClass = "icon-picture")]
[assembly: RegisterSection("Acme.Sections.TwoColumns", "Two columns", customViewName: "~/Views/Shared/Sections/_TwoColumns.cshtml")]

namespace Acme.Web.Components.Widgets
{
    public class HeroViewComponent : ViewComponent
    {
        public const string IDENTIFIER = "Acme.Widgets.Hero";
    }

    public class BaseSpacingProperties : IWidgetProperties
    {
        [EditingComponent(DropDownComponent.IDENTIFIER, Label = "Top spacing", Order = 90)]
        [EditingComponentProperty("DataSource", "none\r\nsmall\r\nlarge")]
        public string SpacingTop { get; set; } = "none";
    }

    public class HeroWidgetProperties : BaseSpacingProperties
    {
        [EditingComponent(TextInputComponent.IDENTIFIER, Label = "Heading", Order = 0)]
        public string Heading { get; set; }

        // Not editable: no attribute.
        public bool Internal { get; set; }

        [EditingComponent(MediaFilesSelector.IDENTIFIER, Label = "Image", Order = 1)]
        public IEnumerable<MediaFilesSelectorItem> Image { get; set; } = new List<MediaFilesSelectorItem>();
    }
}
